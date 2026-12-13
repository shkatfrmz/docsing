// How the sender handles requests for a verified copy of a signed document.
export const COPY_CHOICES = [
  { id: "auto", short: "Auto approve", label: "Send automatically", hint: "Sent as soon as they confirm their email" },
  { id: "manual", short: "Manual approve", label: "Ask me first", hint: "I approve or deny each request" },
  { id: "none", short: "Don't share copies", label: "Don't send copies", hint: "They can still check a copy they have" },
];
