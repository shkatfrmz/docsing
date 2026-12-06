// Syncing DocySign accounts from Active Directory: on demand from Admin, and
// on a schedule when one is set there.
const store = require("./store");
const directory = require("./directory");

const CHECK_EVERY_MS = 5 * 60 * 1000;
let running = null;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function sync() {
  const settings = directory.getSettings();
  if (!directory.ldapReady(settings)) {
    throw fail(400, "Turn on Active Directory sign-in and save the directory server and search base first.");
  }
  const people = await directory.ldapListPeople(settings.ldap);
  // A wrong search base or a service account that cannot read users looks
  // like an empty directory. Disabling every account because of that would
  // lock the whole company out, so change nothing.
  if (!people.some((p) => p.active)) {
    throw fail(
      409,
      `Active Directory returned no enabled users with an email address under ${settings.ldap.baseDn}` +
        (settings.ldap.allowedGroup ? " in the allowed group" : "") +
        ". Nothing was changed. Check the search base, the group and the service account's rights."
    );
  }
  return store.syncDirectoryUsers(people);
}

/** Runs one sync, or joins the one already running. Failures are recorded. */
function runSync() {
  if (!running) {
    running = sync()
      .catch((err) => {
        store.saveDirectorySyncError(err.message);
        throw err;
      })
      .finally(() => {
        running = null;
      });
  }
  return running;
}

function due(now = Date.now()) {
  const settings = directory.getSettings();
  const hours = Number(settings.ldap.syncHours) || 0;
  if (!hours || !directory.ldapReady(settings) || !settings.ldap.bindDn) return false;
  const last = store.getDirectorySync();
  const at = last ? new Date(last.at).getTime() : 0;
  return !Number.isFinite(at) || now - at >= hours * 60 * 60 * 1000;
}

/** Checks every few minutes whether a scheduled sync is due. */
function startSchedule() {
  const tick = () => {
    if (running || !due()) return;
    runSync()
      .then((r) =>
        console.log(`Active Directory sync: ${r.created} added, ${r.updated} updated, ${r.disabled} disabled, ${r.enabled} enabled again`)
      )
      .catch((err) => console.error(`Active Directory sync failed: ${err.message}`));
  };
  const timer = setInterval(tick, CHECK_EVERY_MS);
  timer.unref();
  setTimeout(tick, 30 * 1000).unref();
  return timer;
}

module.exports = { runSync, startSchedule, due };
