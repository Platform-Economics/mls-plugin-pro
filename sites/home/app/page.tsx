import styles from "./page.module.css";

const LVR_URL = "https://lvr.mlsplugin.pro";

const steps = [
  {
    title: "An association joins",
    body: "associations/<mls>/ records the MLS, its members and its policy. The association brings the members and the rights; the marketplace brings the product.",
  },
  {
    title: "An agent registers",
    body: "The account is free. Membership is verified by a code sent to the registered email and phone — the agent enters either code.",
  },
  {
    title: "The agent selects vendors",
    body: "Each active vendor or MCP connection is $10 per month. The agent chooses, not the association and not the marketplace.",
  },
  {
    title: "Contracts are accepted",
    body: "Agent and vendor agreements are stored privately with SHA-256 digests. An accepted version is immutable.",
  },
  {
    title: "The agent subscribes",
    body: "One subscription per agent, with quantity equal to the active MCP connections. The payment provider owns methods, invoices and cancellation.",
  },
  {
    title: "The plugin is generated",
    body: "Generation needs at least one active vendor connection. The plugin merges the MCP servers and tools the agent selected.",
  },
];

const pricing = [
  {
    label: "Account creation",
    price: "Free",
    detail: "No card, no membership purchase. Verification is what gates access, not payment.",
  },
  {
    label: "Active MCP connection",
    price: "$10",
    suffix: "/ month",
    detail: "Per agent and vendor. This is the only billable unit in the marketplace.",
    featured: true,
  },
  {
    label: "Plugin generation",
    price: "Requires 1+",
    suffix: "connection",
    detail: "A generated plugin is reproducible from its vendor set and MCP server list.",
  },
];

const boundaries = [
  {
    title: "No credentials in git",
    body: "Vendor, feed and payment secrets are referenced by name only and stored encrypted at rest.",
  },
  {
    title: "Private contracts",
    body: "Agreement objects live in private storage; downloads are authorized and short-lived.",
  },
  {
    title: "No shared product data",
    body: "No shared application database, keys, cookies or hostnames between the marketplace and the vendors' own products.",
  },
  {
    title: "The member MCP is member-only",
    body: "It answers member lookup and verification claims. It is not the offer catalog, the property or transaction API, or an association plugin.",
  },
  {
    title: "Identity is not a directory lookup",
    body: "A member record is not proof. Signup requires the email or phone code, association SSO, or a documented step-up verification.",
  },
  {
    title: "Billing stays with the payment provider",
    body: "The app mirrors subscription state and checks entitlement at login. It never handles card data.",
  },
  {
    title: "Vendor selection is explicit",
    body: "The agent's selected vendor supplies the data. There is no silent fallback to an association credential or a direct feed.",
  },
];

const liveNow = [
  "Signup with email and SMS verification",
  "Admin MCP connection and member search",
  "Exact MLS member lookup through the association's approved vendor",
  "Public profile opt-in and revocation",
];

const stillPlanned = [
  "Real email and SMS delivery needs a live test with a consenting member",
  "Contract storage routes and the login entitlement read",
  "Association-owned billing — the first phase bills through an existing payment account",
];

export default function HomePage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <a className={styles.brand} href="#top" aria-label="MLS Plugin Pro home">
          <span className={styles.brandMark} aria-hidden="true">M</span>
          <span className={styles.brandText}>MLS PLUGIN PRO</span>
        </a>
        <nav className={styles.nav} aria-label="Main">
          <a href="#how">How it works</a>
          <a href="#pricing">Pricing</a>
          <a href="#boundaries">Boundaries</a>
          <a href="#associations">Associations</a>
        </nav>
        <a className={styles.headerCta} href={LVR_URL}>
          Open the LVR deployment
        </a>
      </header>

      <main id="top">
        <section className={styles.hero} aria-labelledby="hero-heading">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>The association marketplace</p>
            <h1 id="hero-heading" className={styles.heroHeading}>
              Connect an association&rsquo;s verified members to the MCP vendors and plugins they choose.
            </h1>
            <p className={styles.heroBody}>
              An association brings its members and their rights. A vendor brings an MCP server and its data.
              An agent selects the vendors it needs, verifies association membership, accepts the contracts,
              and pays for each active connection. The marketplace then generates the agent&rsquo;s plugin from
              the servers and tools that were selected.
            </p>
            <div className={styles.heroActions}>
              <a className={styles.primaryAction} href={LVR_URL}>
                See the first association deployment
              </a>
              <a className={styles.secondaryAction} href="#how">
                How it works
              </a>
            </div>
            <p className={styles.heroNote}>
              Governance is a layer inside the marketplace, not its identity.
            </p>
          </div>

          <figure className={styles.heroFigure} aria-labelledby="hero-figure-caption">
            <div className={styles.heroCard}>
              <div className={styles.heroCardTop}>
                <span className={styles.dot} aria-hidden="true" />
                <span>Agent &rarr; marketplace</span>
              </div>
              <ol className={styles.heroChain}>
                <li>
                  <span className={styles.chainKey}>1</span>
                  <span>Association membership verified</span>
                </li>
                <li>
                  <span className={styles.chainKey}>2</span>
                  <span>Vendors selected and contracts accepted</span>
                </li>
                <li>
                  <span className={styles.chainKey}>3</span>
                  <span>Connections billed per active MCP server</span>
                </li>
                <li>
                  <span className={styles.chainKey}>4</span>
                  <span>Plugin generated from the selection</span>
                </li>
              </ol>
            </div>
            <figcaption id="hero-figure-caption" className={styles.heroCaption}>
              One connected path from membership to a working plugin.
            </figcaption>
          </figure>
        </section>

        <section className={styles.facts} aria-label="At a glance">
          <div className={styles.fact}>
            <span className={styles.factValue}>$10</span>
            <span className={styles.factLabel}>per active MCP connection, per month</span>
          </div>
          <div className={styles.fact}>
            <span className={styles.factValue}>Free</span>
            <span className={styles.factLabel}>to create an agent account</span>
          </div>
          <div className={styles.fact}>
            <span className={styles.factValue}>1</span>
            <span className={styles.factLabel}>association deployment live today</span>
          </div>
        </section>

        <section className={styles.section} id="how" aria-labelledby="how-heading">
          <div className={styles.sectionHead}>
            <p className={styles.eyebrow}>How it works</p>
            <h2 id="how-heading" className={styles.sectionHeading}>
              Two parties bring the assets. The agent brings the decision.
            </h2>
            <p className={styles.sectionBody}>
              The marketplace is the product. The association supplies members and rights; the vendor supplies
              an MCP server and data. Everything else is a step in one sequence.
            </p>
          </div>
          <ol className={styles.steps}>
            {steps.map((step, index) => (
              <li className={styles.step} key={step.title}>
                <span className={styles.stepNumber}>{String(index + 1).padStart(2, "0")}</span>
                <h3 className={styles.stepTitle}>{step.title}</h3>
                <p className={styles.stepBody}>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.sectionTint} id="pricing" aria-labelledby="pricing-heading">
          <div className={styles.sectionHead}>
            <p className={styles.eyebrow}>Pricing</p>
            <h2 id="pricing-heading" className={styles.sectionHeading}>
              One billable unit, counted honestly.
            </h2>
            <p className={styles.sectionBody}>
              A typical agent runs two or three vendors, so the expected bill is twenty to thirty dollars a
              month. Nothing else in the marketplace is priced.
            </p>
          </div>
          <div className={styles.pricingGrid}>
            {pricing.map((tier) => (
              <div
                className={tier.featured ? `${styles.priceCard} ${styles.priceCardFeatured}` : styles.priceCard}
                key={tier.label}
              >
                <p className={styles.priceLabel}>{tier.label}</p>
                <p className={styles.priceValue}>
                  {tier.price}
                  {tier.suffix ? <span className={styles.priceSuffix}> {tier.suffix}</span> : null}
                </p>
                <p className={styles.priceDetail}>{tier.detail}</p>
              </div>
            ))}
          </div>
          <p className={styles.pricingNote}>
            The marketplace operator is merchant of record for this phase. An association does not own or reuse
            the operator&rsquo;s application credentials, database or hostnames.
          </p>
        </section>

        <section className={styles.section} id="boundaries" aria-labelledby="boundaries-heading">
          <div className={styles.sectionHead}>
            <p className={styles.eyebrow}>Boundaries</p>
            <h2 id="boundaries-heading" className={styles.sectionHeading}>
              What the marketplace refuses to do is part of the product.
            </h2>
            <p className={styles.sectionBody}>
              These are enforced boundaries, not marketing copy — each one is a rule the running system
              applies.
            </p>
          </div>
          <ul className={styles.boundaries}>
            {boundaries.map((item, index) => (
              <li className={styles.boundary} key={item.title}>
                <span className={styles.boundaryIndex}>{String(index + 1).padStart(2, "0")}</span>
                <div>
                  <h3 className={styles.boundaryTitle}>{item.title}</h3>
                  <p className={styles.boundaryBody}>{item.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className={styles.sectionTint} id="associations" aria-labelledby="associations-heading">
          <div className={styles.sectionHead}>
            <p className={styles.eyebrow}>Associations</p>
            <h2 id="associations-heading" className={styles.sectionHeading}>
              Each association is its own deployment, on its own hostname.
            </h2>
            <p className={styles.sectionBody}>
              Every association keeps its own hostname, cookies and credentials. They share the product, never
              a login.
            </p>
          </div>
          <div className={styles.associationGrid}>
            <article className={`${styles.associationCard} ${styles.associationLive}`}>
              <div className={styles.associationHead}>
                <h3>Las Vegas REALTORS</h3>
                <span className={styles.liveBadge}>Live</span>
              </div>
              <p className={styles.associationBody}>
                The first association deployment. Member signup, verification, vendor selection and account
                management run on its own host.
              </p>
              <p className={styles.associationHost}>lvr.mlsplugin.pro</p>
              <a className={styles.associationLink} href={LVR_URL}>
                Open the LVR deployment
              </a>
            </article>
            <article className={styles.associationCard}>
              <div className={styles.associationHead}>
                <h3>Your association</h3>
                <span className={styles.pendingBadge}>Template ready</span>
              </div>
              <p className={styles.associationBody}>
                A new association starts from the same product with its own policy, membership record and
                approved vendor list.
              </p>
              <p className={styles.associationHost}>associations/&lt;mls&gt;</p>
              <span className={styles.associationPending}>Not yet deployed</span>
            </article>
          </div>
        </section>

        <section className={styles.section} id="status" aria-labelledby="status-heading">
          <div className={styles.sectionHead}>
            <p className={styles.eyebrow}>Current status</p>
            <h2 id="status-heading" className={styles.sectionHeading}>
              What runs today, and what does not yet.
            </h2>
            <p className={styles.sectionBody}>
              Stated plainly, because a marketplace that overstates itself is not one you should connect to.
            </p>
          </div>
          <div className={styles.statusGrid}>
            <div className={styles.statusColumn}>
              <h3 className={styles.statusHeading}>Live in the LVR deployment</h3>
              <ul className={styles.statusList}>
                {liveNow.map((item) => (
                  <li className={styles.statusDone} key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className={styles.statusColumn}>
              <h3 className={styles.statusHeading}>Not finished</h3>
              <ul className={styles.statusList}>
                {stillPlanned.map((item) => (
                  <li className={styles.statusPending} key={item}>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <span className={styles.footerBrand}>MLS Plugin Pro</span>
        <span className={styles.footerMeta}>
          <a href={LVR_URL}>LVR deployment</a>
          <span className={styles.footerDot} aria-hidden="true" />
          <span>Association rollout in progress</span>
        </span>
      </footer>
    </div>
  );
}
