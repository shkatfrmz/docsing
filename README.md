# DocySign

DocySign is an electronic-signature service that runs on your own server. Teams upload a PDF, place signature fields, send it to colleagues, customers or suppliers, collect their signatures, and download the completed PDF with an audit trail. Documents, signatures and history stay on your organisation’s infrastructure.

## See how it works

[![DocySign in action: creating an account, placing signature fields, signing on a phone and the signed PDF with its QR seal](docs/DocySign-how-to-preview.gif)](https://docysign.technochase.com/#tour)

**[▶ Watch the full tour with sound](https://docysign.technochase.com/#tour)** (2 min 48 s, with captions)

A real walkthrough of the app: create an account (confirmed with an emailed code), upload a PDF, add recipients and automatic reminders, place fields, send, sign on a computer and on a phone, download the signed PDF, check it on the verify page, sign a stack of timesheets at once, give someone who is away a backup signer, and the Admin controls (the Actions menu for each account and the public sign-up switch). The preview above plays on its own; choose it to watch the full narrated video on the DocySign home page. You can also [download the video](frontend/public/landing/docysign-how-to.mp4).

## Features

- Sign up, log in, and log out
- Upload a PDF or start from a sample NDA
- Add recipients (needs to sign / needs to approve)
- Sequential signing order or send to everyone at once
- Optional expiration date and carbon-copy (CC) recipients
- Place, move, and delete fields: signature, initials, full name, date, text, checkbox
- Draw, type, or reuse a saved signature
- Address book of contacts for quick recipient add
- Save envelopes as templates and start new ones from them
- Duplicate any envelope as a new draft
- Void an in-flight envelope and notify every party
- Search sent, inbox, and completed documents
- Real SMTP email (Gmail or Postfix) plus an in-app mailbox
- Signing-request emails with a link to open DocySign and sign
- Completion emails with the final signed PDF attached
- Inbox of documents waiting on you
- Completed library shared with every party on the envelope
- Preview, print, and download the original or stamped PDF
- Recipient picker like Outlook: type a name or email and pick from Active Directory (needs the service account), Microsoft Entra ID (needs the `User.Read.All` application permission with admin consent), DocySign accounts or your contacts
- Audit trail on every envelope: who opened and signed it, when, and from which IP address. An optional certificate page can be added to signed PDFs with `DOCYSIGN_CERTIFICATE_PAGE=true`
- Names, titles and field values in any script (Arabic, Hebrew, Cyrillic, Greek...) are stamped correctly, including right-to-left text
- Works on rotated and cropped PDF pages; fields can be moved, resized and marked optional
- Signing works with mouse, touch and pen

## Tech stack

| Layer | Tools |
| --- | --- |
| Frontend | React 18, Vite 6, React Router, pdf.js |
| Backend | Node.js, Express, multer, pdf-lib |
| Storage | JSON file store (`backend/data/`) and uploaded PDFs (`backend/uploads/`) |

Recipients receive real emails when SMTP is configured (in Admin, or with environment variables). Copies also land in the in-app Mail page. Recipients who sign up with the same email as the envelope see requests in Mail and To sign.

## Project structure

```text
backend/          API server (port 3001)
frontend/         React app (port 5173, proxies /api to the backend)
start.sh          Starts backend and frontend together
```

## Requirements

- Node.js 20 or later (the scripts in `scripts/` install it for you)
- npm

## Setup

```bash
# Backend
cd backend
npm install

# Frontend
cd ../frontend
npm install
```

## Install and run on a server

One script per operating system does everything: installs Node.js and git if they are missing, installs packages, builds the frontend, creates `.env`, and can set DocySign up to start on boot and restart if it crashes. Packages are only reinstalled, and the frontend only rebuilt, when something changed.

First get the code:

```bash
git clone https://github.com/shkatfrmz/docsing.git
cd docsing
```

Then, for your system:

| | Linux | macOS | Windows |
| --- | --- | --- | --- |
| Install | `./scripts/linux/docysign.sh install` | `./scripts/macos/docysign.sh install` | `scripts\windows\docysign.cmd install` |
| Start in this window | `./scripts/linux/docysign.sh start` | `./scripts/macos/docysign.sh start` | `scripts\windows\docysign.cmd start` |
| Run on boot | `./scripts/linux/docysign.sh service-install` | `./scripts/macos/docysign.sh service-install` | `scripts\windows\docysign.cmd service-install` |
| Update to the latest code | `./scripts/linux/docysign.sh update` | `./scripts/macos/docysign.sh update` | `scripts\windows\docysign.cmd update` |
| Is it running? | `... status` | `... status` | `... status` |
| Follow the log | `... logs` | `... logs` | `... logs` |
| Stop running on boot | `... service-remove` | `... service-remove` | `... service-remove` |

How each one works:

- **Linux:** installs Node.js LTS from NodeSource on Debian, Ubuntu, Fedora, RHEL and similar (`apt-get`, `dnf`, `yum`), or from the system packages on openSUSE, Arch and Alpine. The service is a systemd unit (`docysign`) that runs as the user who installed it; logs go to `journalctl -u docysign`. Opens the port in ufw or firewalld if one is active. Needs `sudo` for those steps.
- **macOS:** installs Node.js and git with Homebrew, installing Homebrew first if needed. The service is a launchd daemon (`app.docysign`) that starts at boot; logs go to `logs/docysign.log`. Needs your password for the service steps.
- **Windows:** installs Node.js LTS and git with `winget`. The service is a scheduled task (`DocySign`) that runs at startup as SYSTEM, restarts the app if it stops, and logs to `logs\docysign.log`. Opens the port in Windows Firewall. Asks for administrator rights for the service steps. Run the `.cmd` file from Command Prompt or PowerShell; it bypasses the PowerShell script policy for this script only.

`install` creates `.env` with `APP_URL` set to this machine's address on port 3001. Change it if people reach the server by another name or port; `.env.example` lists every other setting. Back up `backend/data` and `backend/uploads`: that is where all users, envelopes and PDFs are kept.

## Run locally

Start the API, then the UI. The Vite dev server proxies `/api` to `http://127.0.0.1:3001`.

```bash
# Terminal 1
cd backend
npm start

# Terminal 2
cd frontend
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

Or from the repo root (installs dependencies on first run, Ctrl+C stops both):

```bash
bash start.sh
```

## Run in production

Build the frontend once; the API then serves it, so one process on one port runs the whole app.

```bash
cd frontend && npm run build
cd ../backend && APP_URL=https://sign.example.com npm start
```

Set `APP_URL` to the public address of the app. It is used for the links in emails. Without it, links use the address the sender was on when they sent the envelope.

## Tests

```bash
cd backend && npm test
```

The suite starts the API on a spare port with a throwaway data folder and covers access control, validation, sequential signing through to the stamped PDF, declining, voiding, sessions and data-file safety.

## How to use it

1. Create an account (Try free) or sign in.
2. In Workspace, upload a PDF or click Use sample NDA.
3. Add recipients with name and email.
4. Place fields on the PDF for each person. Click the X on a box, or Delete in Placed fields, to remove it.
5. As an admin (the first account created), open Admin and save Gmail (app password) or Postfix SMTP credentials.
6. Send for signature. Each recipient gets a real email with a signing link (`/sign/:token`).
7. Open the link (or Mail / To sign), fill the fields, and finish signing.
8. When everyone has signed, every party gets a completion email with the final PDF attached. The document also appears under Completed.

Use two accounts with different emails to demo the full loop (sender and signer).

## Main routes

| Path | Page |
| --- | --- |
| `/` | Landing |
| `/signup` `/login` | Accounts |
| `/app` | Workspace (Sent, To sign, Completed) |
| `/mail` | In-app mailbox |
| `/contacts` | Address book |
| `/admin` | Users, envelopes and SMTP (admins only) |
| `/prepare/:id` | Place fields and send |
| `/envelope/:id` | Envelope status and audit trail |
| `/preview/:id` | Preview / print / download |
| `/sign/:token` | Signing session (no login required) |

## API

The backend listens on port 3001.

- `POST /api/auth/signup` `POST /api/auth/login` `GET /api/auth/me`
- `GET/POST /api/envelopes` `PUT /api/envelopes/:id` `POST /api/envelopes/:id/send`
- `POST /api/envelopes/:id/remind` `POST /api/envelopes/:id/void` `POST /api/envelopes/:id/duplicate`
- `POST /api/envelopes/:id/template` `GET/DELETE /api/templates` `POST /api/templates/:id/use`
- `GET/POST /api/contacts` `PATCH /api/auth/profile`
- `GET /api/inbox` `GET /api/library` `GET /api/stats` `GET /api/mail`
- `GET/PUT /api/settings/smtp` `POST /api/settings/smtp/test`
- `GET/POST /api/sign/:token`

Copy `.env.example` to `.env` or save credentials in Admin. Do not commit passwords. Gmail needs an [App Password](https://myaccount.google.com/apppasswords), not your normal login.

PDFs are stored under `backend/uploads/`. User, envelope, and mail data live in `backend/data/`. Both directories are gitignored. Set `DOCYSIGN_UPLOADS_DIR` and `DOCYSIGN_DATA_DIR` to keep them elsewhere.

## Company sign-in

Set up in Admin, on the Sign-in tab (or with the variables in `.env.example`). Both can be on at once, alongside DocySign's own accounts. An account is created the first time someone signs in. People who receive a signing link still sign without an account.

| Method | How people sign in | You provide |
| --- | --- | --- |
| Active Directory (LDAP) | Domain username and password on the DocySign sign-in page | Directory server (`ldaps://...`), search base, a read-only service account |
| Microsoft Entra ID | "Sign in with Microsoft" button, on Microsoft's page | An app registration: tenant ID, client ID, client secret, and the redirect address shown in Admin |

For either one you can limit access to a group and map a group to the DocySign admin role. Sign-up can be turned off so only company accounts get in; existing DocySign accounts keep working, so a local admin can always sign in if the directory is down.

## Email

Set up in Admin, or with the variables in `.env.example`. Settings saved in Admin take priority.

| Service | How it connects |
| --- | --- |
| Gmail / Google Workspace | SMTP with an app password |
| Microsoft 365 (recommended) | Graph API with an app registration: tenant ID, client ID, client secret. Needs the `Mail.Send` application permission with admin consent, plus `Mail.ReadWrite` to attach PDFs over 3 MB |
| Microsoft 365 (SMTP with password) | `smtp.office365.com:587`. Microsoft switches password sign-in off by default from the end of December 2026 |
| Internal relay (IIS SMTP, Exchange, Postfix) | The relay's IP address or name, usually port 25, no sign-in. Allow this server's IP address on the relay |
| Azure Communication Services | `smtp.azurecomm.net:587` with an SMTP username and an Entra app client secret |
| Amazon SES, SendGrid, Mailgun, Brevo, Postmark, Resend, Zoho | SMTP, with the host pre-filled |
| Other SMTP server | Any host, port 587 or 465 |

Use "Send a test" in Admin after saving. Without any mail service, messages still appear in the in-app Mail page.

## Security notes

- Documents are only served to the sender, signers and CC recipients of an envelope, or to the holder of a signing link. Sessions are sent as a header, never in a URL.
- Sessions last 30 days. Changing a password signs out every other device. Repeated failed logins are blocked for 15 minutes.
- Mail server certificates are verified. For a server with a self-signed certificate set `SMTP_ALLOW_SELF_SIGNED=true` (servers on localhost are always allowed).
- Back up `backend/data/db.json`. If it is ever damaged the server reports it and refuses to write, rather than starting over with an empty database.

## License

Private project. Update this section if you want to publish under an open-source license.
