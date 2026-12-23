/**
 * Whether a character is logged in: solid green online, hollow grey ring
 * offline, "?" when MCO cannot tell. The three differ in shape as well as
 * color. Offline stays neutral — with 90+ characters it is the routine state.
 */
export default function OnlineDot({ online }: { online: boolean | null }) {
  if (online === null) {
    return (
      <span
        className="online-unknown"
        role="img"
        title="Online status unknown — not checked yet, login expired, or the online scope was not granted (Settings)"
        aria-label="Online status unknown"
        data-online="unknown"
      >
        ?
      </span>
    );
  }
  return (
    <span
      className={online ? 'online-dot' : 'online-dot online-dot--offline'}
      role="img"
      title={online ? 'Online' : 'Offline'}
      aria-label={online ? 'Online' : 'Offline'}
      data-online={online ? 'online' : 'offline'}
    />
  );
}
