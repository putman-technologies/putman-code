import { ApprovalsInboxButton, useApprovalsInbox } from "../sidebar/ApprovalsInbox";

/** The header's Approvals pill appears only while something waits on the user. */
export function ChatHeaderApprovals() {
  const { count } = useApprovalsInbox();
  if (count === 0) return null;
  return (
    <span className="hidden @lg/chat-header:inline-flex">
      <ApprovalsInboxButton variant="pill" />
    </span>
  );
}
