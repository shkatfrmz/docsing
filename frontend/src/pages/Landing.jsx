import { Link } from "react-router-dom";
import { useAuth } from "../auth.jsx";
import Logo from "../components/Logo.jsx";

// A signed page with its completion badge, in the app's own colours.
function DocumentArt() {
  return (
    <svg className="clay-scene" viewBox="0 0 480 300" fill="none" aria-hidden="true">
      <rect x="120" y="26" width="220" height="260" rx="4" fill="#ffffff" stroke="#e0e0e0" />
      <rect x="146" y="56" width="120" height="10" rx="2" fill="#242424" />
      <rect x="146" y="84" width="168" height="6" rx="2" fill="#e0e0e0" />
      <rect x="146" y="100" width="160" height="6" rx="2" fill="#e0e0e0" />
      <rect x="146" y="116" width="168" height="6" rx="2" fill="#e0e0e0" />
      <rect x="146" y="132" width="120" height="6" rx="2" fill="#e0e0e0" />
      <rect x="146" y="156" width="168" height="6" rx="2" fill="#e0e0e0" />
      <rect x="146" y="172" width="140" height="6" rx="2" fill="#e0e0e0" />
      <path d="M150 236c10-22 18-22 22-8s10 8 16-6 12 18 22 4 16-10 26 2" stroke="#0c3b5e" strokeWidth="3" strokeLinecap="round" />
      <line x1="146" y1="250" x2="250" y2="250" stroke="#424242" strokeWidth="1.5" />
      <rect x="268" y="226" width="50" height="22" rx="2" fill="#ebf3fc" stroke="#0f6cbd" strokeWidth="1.5" strokeDasharray="4 3" />
      <rect x="40" y="74" width="120" height="44" rx="4" fill="#ffffff" stroke="#e0e0e0" />
      <circle cx="62" cy="96" r="10" fill="#dff6dd" />
      <path d="m57 96 4 4 7-8" stroke="#107c10" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="80" y="88" width="64" height="6" rx="2" fill="#242424" />
      <rect x="80" y="100" width="44" height="5" rx="2" fill="#bdbdbd" />
      <rect x="300" y="178" width="140" height="44" rx="4" fill="#0f6cbd" />
      <rect x="318" y="194" width="104" height="8" rx="2" fill="#ffffff" />
      <rect x="318" y="208" width="64" height="5" rx="2" fill="#c7e0f4" />
    </svg>
  );
}

export default function Landing() {
  const { user } = useAuth();
  return (
    <>
      <section className="hero">
        <div>
          <div className="kicker">Electronic signatures</div>
          <h1 className="serif">Get any PDF signed without the chase.</h1>
          <p>
            DocySign helps teams send contracts, collect signatures from teammates
            and managers, and download a completed file with a full audit trail.
          </p>
          <div className="hero-cta">
            <Link to={user ? "/app" : "/signup"} className="btn btn-primary">
              {user ? "Open DocySign" : "Get started"}
            </Link>
            {!user && <Link to="/login" className="btn btn-ghost">Sign in</Link>}
          </div>
          <div className="stats">
            <div className="stat"><b>Inbox</b><span>Requests land by email</span></div>
            <div className="stat"><b>Routing</b><span>Sequential or parallel</span></div>
            <div className="stat"><b>Templates</b><span>Reuse field placement</span></div>
          </div>
        </div>
        <div className="hero-illustration-card">
          <DocumentArt />
        </div>
      </section>

      <section className="features" id="product">
        <div className="feature feature-pink">
          <h3>Prepare any PDF</h3>
          <p>Drop a contract or start from a sample NDA. Place signature, name, and date fields exactly where they belong.</p>
          <div className="mock-chip">Signature field</div>
        </div>
        <div className="feature feature-teal">
          <h3>Route to people</h3>
          <p>Add teammates, managers, or outside signers. Send in parallel or in order. Each person gets a private link and only fills their fields.</p>
          <div className="mock-chip">Needs to sign</div>
        </div>
        <div className="feature feature-lavender">
          <h3>Download the original</h3>
          <p>When everyone signs, DocySign stamps the PDF and attaches a certificate of completion you can archive.</p>
          <div className="mock-chip">Completed</div>
        </div>
      </section>

      <section className="cta-band" id="get-started">
        <div>
          <h2 className="serif">Send the next agreement today.</h2>
          <p>Create an account, upload a PDF, and invite your first signer in a few minutes.</p>
          <div style={{ marginTop: 24 }}>
            <Link to={user ? "/app" : "/signup"} className="btn btn-on-bar">
              {user ? "Go to Home" : "Get started"}
            </Link>
          </div>
        </div>
      </section>

      <footer className="footer">
        <div className="footer-inner">
          <div>
            <div className="brand" style={{ marginBottom: 12 }}>
              <Logo size={28} />
            </div>
            <p>Electronic signatures for teams that still need a real PDF at the end.</p>
          </div>
          <div>
            <h4>Product</h4>
            <a href="#product">Prepare</a>
            <a href="#product">Inbox</a>
            <a href="#product">Audit trail</a>
          </div>
          <div>
            <h4>Solutions</h4>
            <a href="#product">HR offers</a>
            <a href="#product">Vendor NDAs</a>
            <a href="#product">Approvals</a>
          </div>
          <div>
            <h4>Resources</h4>
            <Link to="/signup">Create account</Link>
            <Link to="/login">Sign in</Link>
          </div>
        </div>
      </footer>
    </>
  );
}
