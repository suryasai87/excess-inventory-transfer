"""Threaded comments with @mentions, resolve / edit rules, notifications and the live activity feed."""
from __future__ import annotations

from conftest import act, as_user, needs_pg, p, persona

from backend.domain.comments import parse_mentions

pytestmark = needs_pg

ETHAN = persona("ethan.brooks")


def first_request(client, column: str) -> dict:
    board = client.get("/api/board").json()["data"]
    return next(col for col in board["columns"] if col["id"] == column)["cards"][0]


def test_mention_parser_handles_local_parts_full_emails_and_punctuation():
    people = {p(h): {} for h in ("sofia.marchetti", "nina.patel", "sam.okafor")}
    body = ("@sofia.marchetti can you check? cc @nina.patel@halcyon-medtech.example, and @sam.okafor. "
            "Not a mention: me@sam.okafor or @unknown.person — @sofia.marchetti again")
    assert parse_mentions(body, people) == [p("sofia.marchetti"), p("nina.patel"), p("sam.okafor")]


def test_comment_with_mentions_notifies_mentioned_requester_and_assignee(client, seeded):
    card = first_request(client, "FINANCE")
    rid = card["request_id"]
    assignee = card["current_assignee"]["email"]
    r = client.post(f"/api/requests/{rid}/comments",
                    json={"body": "Looping in @nina.patel and @julia.novak@halcyon-medtech.example on the allocation.",
                          "kind": "QUESTION", "stage": "FINANCE"}, headers=persona("chloe.martin"))
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["mentions"] == [p("nina.patel"), p("julia.novak")] and c["kind"] == "QUESTION" and c["stage"] == "FINANCE"
    assert c["thread_id"] == c["comment_id"] and c["parent_id"] is None and c["real_user"]
    kinds = dict(seeded.query("SELECT recipient_email, kind FROM {s}.notification WHERE request_id = %s AND actor_email = %s",
                              (rid, p("chloe.martin"))))
    assert kinds[p("nina.patel")] == "MENTION" and kinds[p("julia.novak")] == "MENTION"
    assert kinds[assignee] == "COMMENT" and kinds[card["requester"]["email"]] == "COMMENT"
    assert p("chloe.martin") not in kinds
    reply = client.post(f"/api/requests/{rid}/comments", json={"body": "Allocation is fine.", "parent_id": c["comment_id"]},
                        headers=persona("nina.patel")).json()
    assert reply["thread_id"] == c["comment_id"] and reply["parent_id"] == c["comment_id"]
    d = client.get(f"/api/requests/{rid}").json()["data"]
    thread = next(t for t in d["threads"] if t["root"]["comment_id"] == c["comment_id"])
    assert [x["comment_id"] for x in thread["replies"]] == [reply["comment_id"]]
    assert d["open_questions"] >= 1
    ev = client.get("/api/events?since=0&limit=500").json()["events"]
    assert any(e["kind"] == "question" and e["request_id"] == rid for e in ev)


def test_comment_validation_and_permissions(client, seeded):
    rid = first_request(client, "TRADE")["request_id"]
    assert client.post(f"/api/requests/{rid}/comments", json={"body": "   "}, headers=ETHAN).json()["code"] == "body_required"
    assert client.post(f"/api/requests/{rid}/comments", json={"body": "x" * 4001}, headers=ETHAN).status_code == 400
    assert client.post(f"/api/requests/{rid}/comments", json={"body": "hi", "kind": "DECISION"},
                       headers=ETHAN).status_code == 400
    other = first_request(client, "IBP")["request_id"]
    foreign = client.get(f"/api/requests/{other}").json()["data"]["threads"]
    if foreign:
        r = client.post(f"/api/requests/{rid}/comments", json={"body": "hi", "parent_id": foreign[0]["root"]["comment_id"]},
                        headers=ETHAN)
        assert r.status_code == 400 and r.json()["code"] == "invalid_parent"
    assert client.post("/api/requests/XFER-99999/comments", json={"body": "hi"}, headers=ETHAN).status_code == 404


def test_edit_is_author_only_and_resolve_is_root_only(client, seeded):
    card = first_request(client, "IBP")
    rid = card["request_id"]
    root = client.post(f"/api/requests/{rid}/comments", json={"body": "Root question for @grace.liu", "kind": "QUESTION"},
                       headers=persona("chloe.martin")).json()
    reply = client.post(f"/api/requests/{rid}/comments", json={"body": "a reply", "parent_id": root["comment_id"]},
                        headers=persona("grace.liu")).json()
    assert client.patch(f"/api/comments/{root['comment_id']}", json={"body": "hijack"},
                        headers=persona("grace.liu")).status_code == 403
    edited = client.patch(f"/api/comments/{root['comment_id']}", json={"body": "Root question for @grace.liu and @omar.haddad"},
                          headers=persona("chloe.martin")).json()
    assert edited["edited_at"] and edited["mentions"] == [p("grace.liu"), p("omar.haddad")]
    assert seeded.one("SELECT count(*) FROM {s}.notification WHERE kind = 'MENTION' AND recipient_email = %s "
                      "AND request_id = %s", (p("omar.haddad"), rid)) == 1     # new mention notified once
    assert client.patch(f"/api/comments/{reply['comment_id']}", json={"resolved": True},
                        headers=persona("chloe.martin")).json()["code"] == "not_thread_root"
    assert client.patch(f"/api/comments/{root['comment_id']}", json={"resolved": True},
                        headers=persona("rafael.costa")).status_code == 403
    done = client.patch(f"/api/comments/{root['comment_id']}", json={"resolved": True}, headers=ETHAN)   # requester
    assert done.status_code == 200 and done.json()["resolved"] and done.json()["resolved_by"] == p("ethan.brooks")
    reopened = client.patch(f"/api/comments/{root['comment_id']}", json={"resolved": False},
                            headers=persona("sam.okafor")).json()                                       # coordinator
    assert reopened["resolved"] is False and reopened["resolved_at"] is None
    assert client.patch("/api/comments/999999", json={"resolved": True}, headers=ETHAN).status_code == 404


def test_notifications_list_and_mark_read(client, seeded):
    who = persona("ethan.brooks")
    body = client.get("/api/notifications", headers=who).json()["data"]
    assert body["items"] and body["unread"] >= 1
    unread = client.get("/api/notifications?unread_only=true", headers=who).json()["data"]["items"]
    assert unread and all(n["read_at"] is None for n in unread)
    r = client.post("/api/notifications/read", json={"ids": [unread[0]["notification_id"]]}, headers=who).json()
    assert r["updated"] == 1 and r["unread"] == body["unread"] - 1
    assert client.post("/api/notifications/read", json={"all": True}, headers=who).json()["unread"] == 0
    assert client.post("/api/notifications/read", json={}, headers=who).status_code == 400
    other = client.get("/api/notifications", headers=persona("sofia.marchetti")).json()["data"]
    assert other["unread"] >= 1                                       # only Ethan's were marked


def test_events_feed_cursor_and_request_ids(client, seeded):
    first = client.get("/api/events").json()
    assert first["degraded_reason"] is None and len(first["events"]) == 20
    cursor = first["cursor"]
    assert client.get(f"/api/events?since={cursor}").json() == {"cursor": cursor, "events": [], "degraded_reason": None}
    card = first_request(client, "FINANCE")
    act(client, card["request_id"], "nudge", persona("julia.novak"))
    new = client.get(f"/api/events?since={cursor}").json()
    assert [e["kind"] for e in new["events"]] == ["nudge"] and new["events"][0]["request_id"] == card["request_id"]
    assert new["events"][0]["actor"]["email"] == p("julia.novak") and new["events"][0]["real_user"]
    assert new["cursor"] == new["events"][0]["event_id"] > cursor


def test_anonymous_callers_cannot_write(client, seeded, monkeypatch):
    from backend.core import config

    monkeypatch.setenv("DATABRICKS_APP_NAME", "eit-test")
    config.reset_settings()
    rid = first_request(client, "FINANCE")["request_id"]
    assert client.post(f"/api/requests/{rid}/comments", json={"body": "who am I"}).status_code == 403
    assert client.post(f"/api/requests/{rid}/actions", json={"action": "nudge", "expected_version": 1}).status_code == 403
    assert client.get("/api/board", headers=as_user("someone@example.org")).status_code == 200
