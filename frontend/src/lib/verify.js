// How the sender handles requests for a verified copy of a signed document.
export const COPY_CHOICES = [
  { id: "auto", label: "Send automatically", hint: "after they confirm their email" },
  { id: "manual", label: "Ask me first", hint: "I approve each request" },
  { id: "none", label: "Don't send copies", hint: "they can still check a copy they have" },
];
