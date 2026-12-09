// The document folders in the left menu. Home shows one at a time with
// /app?folder=<id>; the server counts them at /api/folders.
export const FOLDERS = [
  {
    id: "action",
    label: "Needs my signature",
    icon: "pen",
    empty: "Nothing to sign",
    emptyHint: "Documents waiting for your signature appear here, with a Sign button.",
    // Shown as a highlighted badge: these need the person to act.
    urgent: true,
  },
  {
    id: "waiting",
    label: "Waiting for others",
    icon: "clock",
    empty: "Nothing waiting",
    emptyHint: "Documents you sent that others still need to sign appear here.",
  },
  {
    id: "drafts",
    label: "Drafts",
    icon: "draft",
    empty: "No drafts",
    emptyHint: "Documents you started but haven't sent yet appear here.",
  },
  {
    id: "completed",
    label: "Completed",
    icon: "done",
    empty: "No completed documents yet",
    emptyHint: "When everyone has signed, the final PDF appears here for every participant.",
  },
  {
    id: "closed",
    label: "Declined & expired",
    icon: "closed",
    empty: "Nothing declined, voided or expired",
    emptyHint: "Documents that were declined, voided or ran out of time appear here.",
  },
];

export const folderById = (id) => FOLDERS.find((f) => f.id === id) || null;

// Something on the page changed what is in the folders (sent, signed,
// deleted…): the menu refreshes its counts when this event fires.
export const FOLDERS_CHANGED = "docysign:folders-changed";
export function foldersChanged() {
  window.dispatchEvent(new Event(FOLDERS_CHANGED));
}
