"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Database, Eye, ListFilter, ShieldCheck, UserRoundCheck } from "lucide-react";
import styles from "./lvr-ai-learning.module.css";

const lessons = [
  {
    title: "AI Governance For Associations",
    points: [
      "AI governance establishes professional boundaries inside chat. An association can restrict how its listing data is used and require an authorized feed through a licensed real estate agent before buyers can view available inventory.",
      "These controls matter when platforms use association data to power AI search. Monetized listing placement can limit consumer choice and extract value without compensating the listing agent or broker.",
    ],
    flow: [
      { icon: Database, title: "Association data", detail: "Set access and display rules." },
      { icon: UserRoundCheck, title: "Licensed agent", detail: "Verify access to an authorized feed." },
      { icon: Eye, title: "Buyer view", detail: "Show eligible inventory with its source." },
    ],
  },
  {
    title: "Keep the agent and data source visible",
    points: [
      "AI can help a buyer narrow a search, explain listing facts, and carry criteria into the next step. The agent remains available for local advice, tours, and professional judgment.",
      "Clear attribution lets buyers see where listing facts came from and whose services they can choose. An introduction or sharing of buyer details should follow the buyer’s choice.",
    ],
    flow: [
      { icon: ListFilter, title: "Buyer criteria", detail: "Apply the buyer’s location and preferences." },
      { icon: Database, title: "Listing evidence", detail: "Show the source and required attribution." },
      { icon: UserRoundCheck, title: "Agent choice", detail: "Let the buyer choose when to connect." },
    ],
  },
  {
    title: "Make listing placement accountable",
    points: [
      "The order of AI search results affects which homes buyers see and which sellers get exposure. Associations can define how results are ranked and require clear disclosure when payment affects placement.",
      "Give buyers a visible sort choice and a way to inspect which filters were applied. Give the association a way to check whether the display follows its rules.",
    ],
    flow: [
      { icon: ListFilter, title: "Visible sort", detail: "Show how the results were ordered." },
      { icon: Eye, title: "Placement disclosure", detail: "Identify paid placement when it appears." },
      { icon: ShieldCheck, title: "Association oversight", detail: "Check that displays follow the rules." },
    ],
  },
  {
    title: "Connect with your favorite vendors",
    points: [
      "Give clients access to the services you already trust. Where approved integrations are available, connect your MLS, mortgage, and title and escrow providers and show what each one can do.",
      "Keep the provider visible at each step so buyers and sellers know who supplied the information and can choose whom to work with.",
    ],
    flow: [
      { icon: UserRoundCheck, title: "Choose your vendors", detail: "Find approved providers you want to work with." },
      { icon: ShieldCheck, title: "Connect approved services", detail: "Verify the connection and its available capabilities." },
      { icon: Eye, title: "Show what’s available", detail: "Make each connected service visible to clients." },
    ],
  },
  {
    title: "Add intelligence to your search",
    points: [
      "A listing shows the asking price. Connected vendors can help buyers understand what the home may cost per month and how much cash they may need at closing.",
      "For an eligible property, combine authorized listing data, mortgage scenarios, and available settlement fees to compare a new loan with an assumption. Show which figures are estimates and which still need verification.",
    ],
    flow: [
      { icon: Database, title: "Start with the property", detail: "Use the authorized listing and its price." },
      { icon: ListFilter, title: "Compare financing", detail: "Evaluate payment and cash needed against the buyer’s limits." },
      { icon: ShieldCheck, title: "Verify the details", detail: "Show which provider supplied each figure." },
    ],
  },
  {
    title: "Get discovered in your marketplace",
    points: [
      "An opted-in, verified agent profile gives buyers and sellers a direct way to find you and see the services you offer in Las Vegas, Henderson, and Clark County.",
      "Make your local expertise and available technology visible so consumers can choose an agent based on the help they need, from comparing homes to arranging a tour.",
    ],
    flow: [
      { icon: UserRoundCheck, title: "Publish your profile", detail: "Make your verified professional profile visible." },
      { icon: Eye, title: "Show your services", detail: "Describe the local areas and capabilities you support." },
      { icon: ListFilter, title: "Let clients choose", detail: "Give buyers and sellers a clear path to your profile." },
    ],
  },
];

export default function LvrAiLearning({ opening }: { opening: (learnButton: ReactNode) => ReactNode }) {
  const [index, setIndex] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const headings = useRef<(HTMLHeadingElement | null)[]>([]);
  const navigate = (next: number) => {
    const target = Math.max(0, Math.min(lessons.length, next));
    if (target === index) return;
    setIndex(target);
    requestAnimationFrame(() => {
      if (target === 0) trigger.current?.focus({ preventScroll: true });
      else headings.current[target - 1]?.focus({ preventScroll: true });
    });
  };

  return (
    <section className={styles.presentation} aria-label="LVR homepage presentation" onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      navigate(index + (event.key === "ArrowLeft" ? -1 : 1));
    }}>
      <div className={styles.viewport}>
        <div className={styles.track} style={{transform: `translateX(-${index * 100}%)`}}>
          <div className={styles.frame} inert={index !== 0} aria-hidden={index !== 0}>
            {opening(<button ref={trigger} type="button" className={styles.trigger} onClick={() => navigate(1)}>Learn More About AI <ArrowRight size={17} aria-hidden="true"/></button>)}
          </div>
          {lessons.map((lesson, slide) => (
            <section key={lesson.title} className={`${styles.frame} ${styles.slide}${slide === 0 ? ` ${styles.associationSlide}` : ""}`} inert={slide + 1 !== index} aria-hidden={slide + 1 !== index}>
              <div className={styles.copy}>
                {slide === 0 && <div className={styles.associationBrand}><img src="/lvr-logo.png" width={42} height={42} alt=""/><span>Las Vegas REALTORS®</span></div>}
                <h2 tabIndex={-1} ref={element => { headings.current[slide] = element; }}>{lesson.title}</h2>
                {lesson.points.map(point => <p key={point}>{point}</p>)}
              </div>
              <ol className={styles.flow}>
                {lesson.flow.map(({icon: Icon, title, detail}) => (
                  <li key={title}><Icon size={28} aria-hidden="true"/><strong>{title}</strong><span>{detail}</span></li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </div>
      {index > 0 && <div className={styles.controls}>
        <button type="button" onClick={() => navigate(index - 1)}><ArrowLeft size={17} aria-hidden="true"/> {index === 1 ? "Opening hero" : "Previous"}</button>
        <span className={styles.position}>{index} / {lessons.length}</span>
        {index < lessons.length
          ? <button type="button" onClick={() => navigate(index + 1)}>Next <ArrowRight size={17} aria-hidden="true"/></button>
          : <button type="button" onClick={() => navigate(0)}>Back to start</button>}
      </div>}
    </section>
  );
}
