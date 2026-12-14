// Suggestions for the recipient picker: the person's own contacts, DocySign
// accounts, and, when they are set up, Active Directory and Microsoft Entra ID.
const store = require("./store");
const directory = require("./directory");
const graph = require("./graph");

const LIMIT = 10;

function matches(q, ...values) {
  const needle = q.toLowerCase();
  return values.some((v) =>
    String(v || "")
      .toLowerCase()
      .split(/[\s@._-]+/)
      .concat(String(v || "").toLowerCase())
      .some((part) => part.startsWith(needle))
  );
}

/**
 * Returns { people: [{ name, email, detail, source }], problems: [string] }.
 * A directory that fails does not stop the others; its error goes into
 * problems so an admin can see why its results are missing.
 */
async function searchPeople(user, query) {
  const q = String(query || "").trim().slice(0, 100);
  const settings = directory.getSettings();
  const problems = [];
  const lists = [];

  // Company directories and the list of DocySign accounts are for staff. When
  // a directory is set up, an account someone made for themselves on the
  // sign-up page (a client who once signed something, say) sees only its own
  // contacts, unless it has since signed in through the directory. Accounts
  // an admin created, and directory accounts, are staff.
  const directoryOn = directory.entraReady(settings) || directory.ldapReady(settings);
  const staff = !directoryOn || store.isAdmin(user) || !user.selfSignup
    || ["ldap", "entra"].includes(user.linkedSource);

  const contacts = store
    .listContacts(user.id)
    .filter((c) => !q || matches(q, c.name, c.email, c.company))
    .map((c) => ({ name: c.name, email: c.email, detail: c.company || "", source: "contact" }));
  lists.push(contacts);

  if (q && staff) {
    lists.push(
      store
        .listUsers()
        .filter((u) => u.id !== user.id && !u.disabled && matches(q, u.name, u.email))
        .map((u) => ({ name: u.name, email: u.email, detail: "", source: "docysign" }))
    );
  }

  const lookups = [];
  if (staff && directory.entraReady(settings)) {
    lookups.push(
      graph
        .searchPeople(settings.entra, q, LIMIT)
        .then((list) => list.map((p) => ({ ...p, source: "entra" })))
        .catch((err) => {
          problems.push(`Microsoft Entra ID: ${err.message}`);
          return [];
        })
    );
  }
  if (staff && q && directory.ldapReady(settings) && settings.ldap.bindDn) {
    lookups.push(
      directory
        .ldapSearchPeople(q, LIMIT)
        .then((list) => list.map((p) => ({ ...p, source: "ldap" })))
        .catch((err) => {
          problems.push(`Active Directory: ${err.message}`);
          return [];
        })
    );
  }
  // Directory results first: they carry job titles and are the source of truth.
  lists.unshift(...(await Promise.all(lookups)));

  const seen = new Map();
  for (const person of lists.flat()) {
    const key = person.email.toLowerCase();
    const known = seen.get(key);
    if (!known) seen.set(key, { ...person, email: key });
    else if (!known.detail && person.detail) known.detail = person.detail;
  }
  const people = [...seen.values()];
  if (q) {
    const exact = (p) => (p.email === q.toLowerCase() || p.name.toLowerCase() === q.toLowerCase() ? 0 : 1);
    people.sort((a, b) => exact(a) - exact(b));
  }
  return { people: people.slice(0, q ? LIMIT : 25), problems };
}

module.exports = { searchPeople };
