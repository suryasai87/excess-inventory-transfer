import { Link } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";

export default function NotFound() {
  return (
    <div className="py-10" data-testid="not-found">
      <EmptyState title="Page not found" message="That address does not match a page of this app."
        action={<Link to="/how-it-works" className="mt-2 text-ui-sm font-semibold text-primary hover:underline">Go to How It Works</Link>} />
    </div>
  );
}
