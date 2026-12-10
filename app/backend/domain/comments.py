"""Threaded comments on a request: questions / answers / decisions / system notes, ``@mentions`` and resolve.

* Mentions = every ``@handle`` where handle is a directory person's email local part (``@sofia.marchetti``) or the
  full email (``@sofia.marchetti@halcyon-medtech.example``). Each mentioned person gets a ``MENTION`` notification;
  the requester and the current assignee get ``COMMENT`` (never the author).
* A root comment's ``thread_id`` is its own id; replies inherit the thread of their parent.
* Edit the body: author only. Resolve / reopen: thread roots only — requester, current assignee, the root's author,
  or a coordinator.
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any

from psycopg import sql

from backend.core import audit, writes
from backend.core.config import get_settings
from backend.core.errors import Forbidden, NotFound, ValidationFailed
from backend.core.identity import Actor
from backend.domain import clock, feed, perms
from backend.domain import reference as ref
from backend.domain.people import name_of

MAX_BODY = 4000
_MENTION = re.compile(r"(?<![\w.@])@([a-z0-9][a-z0-9._%+-]*(?:@[a-z0-9-]+(?:\.[a-z0-9-]+)+)?)", re.IGNORECASE)


def _t(name: str) -> sql.Composed:
    return sql.SQL("{}.{}").format(sql.Identifier(get_settings().app_schema), sql.Identifier(name))


def parse_mentions(body: str, people: dict[str, dict]) -> list[str]:
    """Emails of the directory people mentioned in ``body`` (order of first mention, no duplicates)."""
    by_local: dict[str, str] = {}
    for email in people:
        by_local.setdefault(email.split("@")[0].lower(), email)
    out: list[str] = []
    for m in _MENTION.finditer(body or ""):
        handle = m.group(1).lower().rstrip(".,;:!?)")
        email = handle if "@" in handle and handle in people else by_local.get(handle)
        if email is None and "@" not in handle:
            # trailing punctuation inside the local part, e.g. "@sofia.marchetti." at a sentence end
            email = by_local.get(handle.rstrip("."))
        if email and email not in out:
            out.append(email)
    return out


def validate_body(body: Any) -> str:
    text = (body if isinstance(body, str) else "").strip()
    if not text:
        raise ValidationFailed("the comment body is required", code="body_required")
    if len(text) > MAX_BODY:
        raise ValidationFailed(f"the comment is longer than {MAX_BODY} characters", code="body_too_long")
    return text


def insert_comment(conn, *, request_id: str, author: str, real_user: str | None, body: str, kind: str,
                   stage: str | None, mentions: list[str], parent_id: int | None, created_at: dt.datetime,
                   thread_id: int | None = None) -> int:
    row = conn.execute(sql.SQL("INSERT INTO {} (request_id, parent_id, thread_id, author_email, real_user, body, kind, "
                               "stage, mentions, created_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                               "RETURNING comment_id").format(_t("comment")),
                       (request_id, parent_id, thread_id, author, real_user, body[:MAX_BODY], kind, stage, mentions,
                        created_at)).fetchone()
    cid = int(row[0])
    if thread_id is None:
        conn.execute(sql.SQL("UPDATE {} SET thread_id = %s WHERE comment_id = %s").format(_t("comment")), (cid, cid))
    return cid


def notify_comment(conn, *, request: dict, author: str, mentions: list[str], assignee: str | None, comment_kind: str,
                   body: str, at: dt.datetime, people: dict[str, dict]) -> None:
    rid = request["request_id"]
    who = name_of(author, people)
    snippet = body if len(body) <= 160 else body[:157] + "…"
    feed.notify(conn, recipients=list(mentions), kind="MENTION", title=f"{who} mentioned you on {rid}", body=snippet,
                request_id=rid, actor=author, created_at=at, exclude=(author,))
    others = [request.get("requester_email"), assignee]
    feed.notify(conn, recipients=[r for r in others if r not in mentions], kind="COMMENT",
                title=f"{who} {'asked a question' if comment_kind == 'QUESTION' else 'commented'} on {rid}",
                body=snippet, request_id=rid, actor=author, created_at=at, exclude=(author,))


def _lock_request(conn, request_id: str) -> dict:
    from backend.core import lakebase

    rows = lakebase.fetch_all(conn, sql.SQL("SELECT * FROM {} WHERE request_id = %s FOR UPDATE").format(
        _t("transfer_request")), (request_id,))
    if not rows:
        raise NotFound(f"no transfer request {request_id}")
    return rows[0]


def add_comment(actor: Actor, request_id: str, body: dict[str, Any], idempotency_key: str | None = None) -> dict:
    """``POST /api/requests/{id}/comments`` → ``Comment`` (201)."""
    from backend.domain import receipts
    from backend.domain.repo import PgRepo
    from backend.domain.views import Ctx, comment_out

    text = validate_body(body.get("body"))
    kind = (body.get("kind") or "COMMENT").upper()
    if kind not in ("COMMENT", "QUESTION"):
        raise ValidationFailed("kind must be COMMENT or QUESTION")
    stage = (body.get("stage") or None)
    stage = stage.upper() if isinstance(stage, str) else None
    if stage and stage not in ref.STAGES:
        raise ValidationFailed(f"stage must be one of {', '.join(ref.STAGES)}")
    parent_id = body.get("parent_id")
    if parent_id is not None:
        try:
            parent_id = int(parent_id)
        except (TypeError, ValueError):
            raise ValidationFailed("parent_id must be a comment id") from None
    key = receipts.validate_key(idempotency_key)
    with writes.transaction() as conn:
        if actor.anonymous:
            raise Forbidden("sign in to comment")
        req = _lock_request(conn, request_id)
        replay = receipts.replay(conn, key, request_id, "comment", actor.email)
        if replay is not None:
            return replay
        repo = PgRepo(conn)
        people = repo.people_map()
        thread_id = None
        if parent_id is not None:
            parent = repo.comment(parent_id)
            if parent is None or parent["request_id"] != request_id:
                raise ValidationFailed("parent_id is not a comment on this request", code="invalid_parent")
            thread_id = int(parent.get("thread_id") or parent["comment_id"])
        mentions = parse_mentions(text, people)
        now = clock.now()
        cid = insert_comment(conn, request_id=request_id, author=actor.email, real_user=actor.real_email, body=text,
                             kind=kind, stage=stage, mentions=mentions, parent_id=parent_id, created_at=now,
                             thread_id=thread_id)
        act = perms.active_step(repo.steps_for(request_id))
        notify_comment(conn, request=req, author=actor.email, mentions=mentions,
                       assignee=act["assignee_email"] if act else None, comment_kind=kind, body=text, at=now,
                       people=people)
        ev_kind = "question" if kind == "QUESTION" else "comment"
        feed.insert_event(conn, occurred_at=now, request_id=request_id, actor=actor.email, real_user=actor.real_email,
                          kind=ev_kind, summary_text=feed.summary(ev_kind, name_of(actor.email, people), request_id),
                          payload={"comment_id": cid, "thread_id": thread_id or cid, "parent_id": parent_id,
                                   "mentions": mentions, "stage": stage})
        audit.record(conn, actor.email, "comment.create", "comment", str(cid),
                     after={"request_id": request_id, "kind": kind, "parent_id": parent_id, "mentions": mentions},
                     real_user=actor.real_email)
        row = repo.comment(cid)
        out = comment_out(row, Ctx(repo, now))  # type: ignore[arg-type]
        receipts.record(conn, key, request_id, "comment", actor.email, out)
        return out


def update_comment(actor: Actor, comment_id: int, body: dict[str, Any]) -> dict:
    """``PATCH /api/comments/{id}`` → ``Comment``."""
    from backend.domain.repo import PgRepo
    from backend.domain.views import Ctx, comment_out

    has_body = body.get("body") is not None
    has_resolved = body.get("resolved") is not None
    if not has_body and not has_resolved:
        raise ValidationFailed("nothing to change (body, resolved)")
    text = validate_body(body["body"]) if has_body else None
    resolved = bool(body["resolved"]) if has_resolved else None
    with writes.transaction() as conn:
        repo = PgRepo(conn)
        c = repo.comment(int(comment_id))
        if c is None:
            raise NotFound(f"no comment {comment_id}")
        req = _lock_request(conn, c["request_id"])
        c = repo.comment(int(comment_id)) or c
        people = repo.people_map()
        act = perms.active_step(repo.steps_for(c["request_id"]))
        if has_resolved and c.get("parent_id") is not None:
            raise ValidationFailed("only a thread's root comment can be resolved", code="not_thread_root")
        if has_body and c.get("kind") == "SYSTEM":
            raise ValidationFailed("system notes cannot be edited", code="system_comment")
        if has_body and actor.email != c["author_email"]:
            raise Forbidden("only the author can edit a comment")
        if has_resolved:
            allowed = (actor.email in (req.get("requester_email"), c["author_email"],
                                       act["assignee_email"] if act else None) or perms.coordinates(actor))
            if not allowed:
                raise Forbidden("only the requester, the current approver, the thread author or a coordinator can "
                                "resolve a thread")
        now = clock.now()
        before = {"body": c["body"], "resolved": c.get("resolved")}
        sets, params = [], []
        new_mentions: list[str] = []
        if has_body:
            mentions = parse_mentions(text or "", people)
            new_mentions = [m for m in mentions if m not in (c.get("mentions") or [])]
            sets += ["body = %s", "mentions = %s", "edited_at = %s"]
            params += [text, mentions, now]
        if has_resolved:
            sets += ["resolved = %s", "resolved_by = %s", "resolved_at = %s"]
            params += [resolved, actor.email if resolved else None, now if resolved else None]
        conn.execute(sql.SQL("UPDATE {} SET " + ", ".join(sets) + " WHERE comment_id = %s").format(_t("comment")),
                     (*params, int(comment_id)))
        if new_mentions:
            feed.notify(conn, recipients=new_mentions, kind="MENTION",
                        title=f"{name_of(actor.email, people)} mentioned you on {c['request_id']}",
                        body=(text or "")[:160], request_id=c["request_id"], actor=actor.email, created_at=now,
                        exclude=(actor.email,))
        if has_resolved:
            feed.insert_event(conn, occurred_at=now, request_id=c["request_id"], actor=actor.email,
                              real_user=actor.real_email, kind="resolve" if resolved else "reopen",
                              summary_text=(feed.summary("resolve", name_of(actor.email, people), c["request_id"])
                                            if resolved else f"{name_of(actor.email, people)} reopened a thread on "
                                                             f"{c['request_id']}"),
                              payload={"comment_id": int(comment_id)})
        audit.record(conn, actor.email, "comment.update", "comment", str(comment_id), before=before,
                     after={"body": text if has_body else c["body"], "resolved": resolved if has_resolved else c.get("resolved")},
                     real_user=actor.real_email)
        return comment_out(repo.comment(int(comment_id)), Ctx(repo, now))  # type: ignore[arg-type]
