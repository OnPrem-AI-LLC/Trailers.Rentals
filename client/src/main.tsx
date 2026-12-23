import { createRoot } from "react-dom/client";
import App from "./App";
// Self-hosted fonts, so no font request leaves the site.
import "@fontsource-variable/libre-franklin"; // body (font-sans)
import "@fontsource/alfa-slab-one"; // headlines and prices (font-display)
import "@fontsource/league-gothic"; // labels, nav, buttons (font-label)
import "@fontsource/saira-stencil-one"; // unit numbers (font-stencil)
import "@fontsource/yellowtail"; // one accent word (font-script)
import "./index.css";

createRoot(document.getElementById("root")!).render(<App />);
