import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { useAuth } from "../auth.jsx";
import Logo from "../components/Logo.jsx";
import FluentIcon from "../components/FluentIcon.jsx";

const SAMPLE_PDF = "/landing/docysign-sample-signed.pdf";
const TOUR_VIDEO = "/landing/docysign-how-to.mp4";

export default function Landing() {
  const { user } = useAuth();
  // Offer "Create account" only while this installation allows sign-up.
  const [signup, setSignup] = useState(false);

  useEffect(() => {
    api.authOptions().then((o) => setSignup(!!o.localSignup)).catch(() => {});
  }, []);

  const primary = user
    ? <Link to="/app" className="btn btn-primary btn-lg">Open DocySign</Link>
    : <Link to="/login" className="btn btn-primary btn-lg">Sign in</Link>;

  return (
    <div className="lp">
      <section className="lp-hero">
        <div className="lp-hero-text">
          <p className="lp-kicker">Electronic signatures, hosted by you</p>
          <h1>Sign documents without them leaving your network.</h1>
          <p className="lp-lead">
            DocySign runs on your organisation&apos;s own server. Staff sign in with their company account,
            requests go out through your mail system, and every completed PDF carries a full audit trail.
          </p>
          <div className="lp-actions">
            {primary}
            {!user && signup && <Link to="/signup" className="btn btn-ghost btn-lg">Create account</Link>}
            <a className="lp-link" href={SAMPLE_PDF} download>
              <FluentIcon name="documentPdf" size={20} />
              See a sample signed PDF
            </a>
          </div>
          <ul className="lp-highlights">
            <li><FluentIcon name="server" /><span><b>Your server</b>Windows, Linux or macOS</span></li>
            <li><FluentIcon name="personKey" /><span><b>Company sign-in</b>Active Directory or Microsoft 365</span></li>
            <li><FluentIcon name="certificate" /><span><b>Audit trail</b>Every open and signature recorded</span></li>
          </ul>
        </div>
        <div className="lp-hero-media">
          <figure className="lp-browser">
            <div className="lp-browser-bar" aria-hidden="true"><span /><span /><span /></div>
            <img src="/landing/home.webp" width="1600" height="1000" alt="DocySign Home: documents waiting for your signature and a table of envelopes with their status" />
          </figure>
          <figure className="lp-phone">
            <img src="/landing/sign-phone.webp" width="720" height="1558" alt="Signing a document on a phone, with the next field highlighted" />
          </figure>
        </div>
      </section>

      <section className="lp-pillars" id="product" aria-label="Why DocySign">
        <article>
          <span className="lp-icon"><FluentIcon name="lock" size={28} /></span>
          <h2>Stays in-house</h2>
          <p>Documents, signatures and history are stored on your server, not a third-party cloud.</p>
        </article>
        <article>
          <span className="lp-icon"><FluentIcon name="peopleTeam" size={28} /></span>
          <h2>Works with your directory</h2>
          <p>Sign in with Active Directory or Microsoft 365. Access and admin rights follow your groups.</p>
        </article>
        <article>
          <span className="lp-icon"><FluentIcon name="certificate" size={28} /></span>
          <h2>Proof built in</h2>
          <p>Every envelope keeps a record of who opened it, who signed it, when, and from which IP address.</p>
        </article>
      </section>

      <section className="lp-video" id="tour" aria-labelledby="tour-title">
        <div className="lp-section-head">
          <p className="lp-kicker">See it in action</p>
          <h2 id="tour-title">A two-minute tour</h2>
          <p className="lp-video-sub">How to send a document, sign it on a computer or a phone, and check it later.</p>
        </div>
        <figure className="lp-browser lp-video-frame">
          <video controls playsInline preload="none" width="1920" height="1080" poster="/landing/how-to-poster.webp">
            <source src={TOUR_VIDEO} type="video/mp4" />
            <track kind="captions" src="/landing/docysign-how-to.vtt" srcLang="en" label="English" />
            <a href={TOUR_VIDEO}>Download the two-minute tour (MP4, 3.7 MB)</a>
          </video>
        </figure>
      </section>

      <section className="lp-how" id="how-it-works">
        <div className="lp-section-head">
          <p className="lp-kicker">How it works</p>
          <h2>From upload to signed PDF in three steps</h2>
        </div>

        <div className="lp-step">
          <div className="lp-step-text">
            <span className="lp-step-num">1</span>
            <h3>Upload a PDF and place the fields</h3>
            <p>Add who needs to sign and in what order, then drag signature, name and date fields onto the page. Each person&apos;s fields get their own colour.</p>
            <ul className="lp-ticks">
              <li><FluentIcon name="checkCircle" size={20} />Sign in order or all at once</li>
              <li><FluentIcon name="checkCircle" size={20} />Save it as a template to reuse</li>
            </ul>
          </div>
          <figure className="lp-browser lp-step-media">
            <div className="lp-browser-bar" aria-hidden="true"><span /><span /><span /></div>
            <img src="/landing/prepare.webp" width="1600" height="1000" loading="lazy" alt="Placing signature, name and date fields for two recipients on a PDF" />
          </figure>
        </div>

        <div className="lp-step lp-step-flip">
          <div className="lp-step-text">
            <span className="lp-step-num">2</span>
            <h3>Everyone signs from their own link</h3>
            <p>Each recipient gets an email with a private link. They are taken from field to field, and can sign on a computer or a phone without an account.</p>
            <ul className="lp-ticks">
              <li><FluentIcon name="mail" size={20} />Sent through your own mail server</li>
              <li><FluentIcon name="history" size={20} />Reminders, and a live view of who has signed</li>
            </ul>
          </div>
          <figure className="lp-browser lp-step-media">
            <div className="lp-browser-bar" aria-hidden="true"><span /><span /><span /></div>
            <img src="/landing/envelope.webp" width="1600" height="1000" loading="lazy" alt="An envelope's progress: sent, signed by the first person, opened by the second" />
          </figure>
        </div>

        <div className="lp-step">
          <div className="lp-step-text">
            <span className="lp-step-num">3</span>
            <h3>Everyone gets the signed PDF</h3>
            <p>When the last person signs, everyone receives the final PDF by email. You can download or print it any time from DocySign.</p>
            <a className="btn btn-ghost" href={SAMPLE_PDF} download>
              <FluentIcon name="download" size={20} />
              Download the sample signed PDF
            </a>
          </div>
          <div className="lp-step-media lp-pages lp-pages-single">
            <img src="/landing/signed-page.webp" width="900" height="1165" loading="lazy" alt="Signed agreement with two handwritten signatures, names and dates" />
          </div>
        </div>
      </section>

      <section className="lp-fit" aria-labelledby="fit-title">
        <div className="lp-section-head">
          <p className="lp-kicker">Fits your setup</p>
          <h2 id="fit-title">Uses what your IT team already runs</h2>
        </div>
        <div className="lp-fit-grid">
          <div><FluentIcon name="personKey" /><h3>Active Directory</h3><p>Domain usernames and passwords, with access and admin roles by group.</p></div>
          <div><FluentIcon name="shieldCheck" /><h3>Microsoft Entra ID</h3><p>&ldquo;Sign in with Microsoft&rdquo;, including your multi-factor rules.</p></div>
          <div><FluentIcon name="mail" /><h3>Your mail system</h3><p>An internal SMTP relay, Exchange, Microsoft 365 or any SMTP service.</p></div>
          <div><FluentIcon name="server" /><h3>Your server</h3><p>One script installs it on Windows, Linux or macOS and keeps it running.</p></div>
        </div>
      </section>

      <section className="lp-band" id="get-started">
        <h2>Ready to send your first document?</h2>
        <p>Sign in with your company account to get started.</p>
        <div className="lp-actions lp-actions-center">
          {user
            ? <Link to="/app" className="btn btn-on-bar btn-lg">Open DocySign</Link>
            : <Link to="/login" className="btn btn-on-bar btn-lg">Sign in</Link>}
        </div>
      </section>

      <footer className="lp-footer">
        <div className="lp-footer-brand">
          <span className="brand"><Logo /></span>
          <p>Electronic signatures, hosted by your organisation.</p>
        </div>
        <nav aria-label="Footer" className="lp-footer-links">
          <a href="#product">Why DocySign</a>
          <a href="#tour">Watch the tour</a>
          <a href="#how-it-works">How it works</a>
          <a href={SAMPLE_PDF} download>Sample signed PDF</a>
          {!user && <Link to="/login">Sign in</Link>}
        </nav>
      </footer>
    </div>
  );
}
