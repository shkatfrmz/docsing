/** How often automatic reminders go out, in words. 0 means off. */
export function reminderText(days) {
  if (!days) return "Off";
  if (days === 1) return "Every day";
  if (days === 7) return "Every week";
  return `Every ${days} days`;
}
