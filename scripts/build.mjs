// CarmelList.com static site generator. No dependencies.
// Usage: node scripts/build.mjs
import fs from "node:fs";
import path from "node:path";
import { enrichArticle, ENRICH_CSS } from "./enrich.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SRC = path.join(ROOT, "src");
const OUT = path.join(ROOT, "docs");
// Config check relaxed: GA4 and form endpoint are optional until they are set up for this site.
const SITE = "https://carmellist.com";
const MAIL = "hello@carmellist.com";
// ---------- Stripe payment links ----------
// Leave a link empty ("") until its Stripe product exists. While it is empty, that button sends people to the contact page instead.
const STRIPE_FEATURED_MONTHLY = "https://buy.stripe.com/eVq7sM4sl5ymc6j54A1Fe0E";   // Featured listing, $19/month
const STRIPE_FEATURED_LIFETIME = "https://buy.stripe.com/aFa7sMgb3aSGeer0Ok1Fe0F";  // Featured listing, $49 one time (lifetime)
const STRIPE_JOB_POST = "https://buy.stripe.com/5kQ28s0c5aSG7Q32Ws1Fe0G";           // Featured job post, $19/month
const STRIPE_GUEST_ARTICLE = "";      // Guest article, $49 one time
const payLink = (stripeUrl, topic) => stripeUrl || `/contact/?about=${topic}`;
const PAY_FEATURED_MONTHLY = payLink(STRIPE_FEATURED_MONTHLY, "featured-monthly");
const PAY_FEATURED_LIFETIME = payLink(STRIPE_FEATURED_LIFETIME, "featured-lifetime");
const PAY_JOB_POST = payLink(STRIPE_JOB_POST, "job-post");
const PAY_GUEST_ARTICLE = payLink(STRIPE_GUEST_ARTICLE, "guest-article");
const STRIPE_LIVE = Boolean(STRIPE_FEATURED_MONTHLY && STRIPE_FEATURED_LIFETIME);
const BUILD_DATE = new Date().toISOString().slice(0, 10);
// Cache-busting version for CSS/JS: changes whenever their source changes.
const ASSET_V = (() => { const h = (str) => { let x = 5381; for (let i = 0; i < str.length; i++) x = ((x * 33) ^ str.charCodeAt(i)) >>> 0; return x.toString(36); };
  return h(["assets/base.css", "assets/extra.css", "assets/main.js", "assets/config.js"].map(f => fs.readFileSync(path.join(SRC, f), "utf8")).join("") + ENRICH_CSS); })();

const read = (p) => fs.readFileSync(path.join(SRC, p), "utf8");
const json = (p) => JSON.parse(read(p));
const esc = (s = "") => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slugify = (s) => String(s).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const write = (rel, html) => {
  const file = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  return rel;
};

// ---------- Data ----------
let places = json("data/places.json").filter(p => !p.live || p.live <= BUILD_DATE); // "live" = the day a new listing goes up
let events = json("data/events.json");
// Newest first: sort by published date, and for posts published the same day, the one added to posts.json last comes first.
const posts = json("data/posts.json").map((p, i) => [p, i]).sort((x, y) => (y[0].published || "").localeCompare(x[0].published || "") || y[1] - x[1]).map(x => x[0]);
// Internal linking: which places each post links to, and which posts mention each place.
const postPlaceLinks = {};
const postsByPlace = {};
for (const p of posts) {
  let html = "";
  try { html = fs.readFileSync(path.join(SRC, "content/blog", p.slug + ".html"), "utf8"); } catch (e) {}
  const slugs = [...new Set([...html.matchAll(/href="\/places\/([^"\/]+)\/"/g)].map(m => m[1]))];
  postPlaceLinks[p.slug] = slugs;
  for (const sl of slugs) (postsByPlace[sl] = postsByPlace[sl] || []).push(p);
}
function relatedPosts(p, n = 6) {
  const mine = new Set(postPlaceLinks[p.slug] || []);
  return posts.filter(x => x.slug !== p.slug).map((x, i) => {
    const shared = (postPlaceLinks[x.slug] || []).filter(sl => mine.has(sl)).length;
    return [x, shared * 3 + (x.category === p.category ? 4 : 0) + Math.max(0, 3 - i / 5)];
  }).sort((a, b) => b[1] - a[1]).slice(0, n).map(x => x[0]);
}

function parseCSV(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter(r => r.some(Boolean)).map(r => Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), (r[i] || "").trim()])));
}
// Approved submissions come from the "City Directory Forms" web app (?site=&tab= returns approved rows only, no contact info).
// The last good copy is kept in src/data/sheet-cache/, so a Google hiccup never drops live listings.
const SHEET_API = "https://script.google.com/macros/s/AKfycbwWkAXm9sR6HFkspBMHDWaGAz1WU8Wk4DlR3V9mW0y4htsNp1kFU3fZB5xks4R4kdI5/exec";
const SHEET_SITE = "carmellist";
async function sheet(tab) {
  const dir = path.join(SRC, "data/sheet-cache"), file = path.join(dir, tab.toLowerCase() + ".csv");
  const approved = (t) => parseCSV(t).filter(r => /^(y|yes|true|1)$/i.test(r.approved || ""));
  if (SHEET_API) for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${SHEET_API}?site=${SHEET_SITE}&tab=${tab}`, { signal: AbortSignal.timeout(30000) });
      const text = await res.text();
      if (!res.ok || !/^"(business|event)_name",/.test(text)) throw new Error("bad reply " + res.status);
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, text);
      return approved(text);
    } catch (e) { console.warn("Sheet fetch failed:", tab, e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
  return fs.existsSync(file) ? approved(fs.readFileSync(file, "utf8")) : [];
}
const CAT_MAP = { "pets and vets": "pets", pets: "pets", restaurant: "restaurants", restaurants: "restaurants", "home services": "home", health: "health", "health and medical": "health", "real estate": "realestate", shopping: "shopping", "kids and classes": "kids", "kids and schools": "kids", "fitness": "fitness", "things to do": "things-to-do", "parks and trails": "parks", "professional services": "services", "beauty and wellness": "beauty", schools: "schools", school: "schools" };
const sheetBiz = await sheet("Businesses");
const CAT_IDS = ["restaurants", "things-to-do", "parks", "arts", "shopping", "nearby", "home", "health", "realestate", "pets", "kids", "schools", "fitness", "beauty", "services", "coming-soon"];
const catOf = (v) => { const k = String(v || "").toLowerCase().trim(); return CAT_IDS.includes(k) ? k : CAT_MAP[k] || "services"; };
const hoursFromRow = (r) => r.hours || "";
const paras = (t) => String(t || "").split(/\n\s*\n|\r?\n/).map(x => x.trim()).filter(Boolean);
for (const r of sheetBiz) {
  const name = r.business_name || r.name; if (!name) continue;
  const slug = slugify(name);
  if (places.some(p => p.slug === slug)) continue;
  const about = paras(r.description);
  places.push({ slug, name, cat: catOf(r.category), type: r.subcategory || r.category || "Local business", schema: "LocalBusiness",
    address: r.address || "", desc: (about[0] || "").split(/(?<=[.!?])\s/)[0].slice(0, 220), about, website: r.website || "", phone: r.phone || "", hours: hoursFromRow(r), selfListed: true, checked: BUILD_DATE });
}
// Editorial takes for listings that come from the Businesses sheet.
{ const TX = json("data/takes-extra.json"); for (const p of places) if (!p.take && TX[p.slug]) Object.assign(p, TX[p.slug]); }
// Paid Featured listings (from the Featured Public tab): upgrade an existing listing or create a new one.
const sheetFeatured = await sheet("Featured");
const PREMIUM_DIR = path.join(SRC, "premium");
for (const r of sheetFeatured) {
  const name = r.business_name; if (!name) continue;
  const fromLink = (String(r.existing_listing || "").match(/\/places\/([a-z0-9-]+)/) || [])[1];
  let p = places.find(x => x.slug === fromLink) || places.find(x => x.slug === slugify(name));
  if (!p) { p = { slug: slugify(name), name, schema: "LocalBusiness" }; places.push(p); }
  const prevLogo = p.logo || "", prevPhotos = p.photos || [];
  const about = paras(r.description);
  Object.assign(p, {
    name, cat: r.category ? catOf(r.category) : p.cat || "services", type: r.subcategory || p.type || "Local business",
    address: p.serviceArea ? "" : r.address || p.address || "", phone: r.phone || p.phone || "", website: r.website || p.website || "", hours: r.hours || p.hours || "",
    ...(about.length ? { about, desc: about[0].split(/(?<=[.!?])\s/)[0].slice(0, 220) } : {}),
    premium: true, deals: r.deals || "", booking: r.booking_url || "", facebook: r.facebook || "", instagram: r.instagram || "",
    mentions: String(r.mention_in || "").split(/\s*,\s*/).filter(Boolean), checked: BUILD_DATE, logo: "", photos: []
  });
  const keepLogo = prevLogo, keepPhotos = prevPhotos;
  // Photos uploaded through the setup page live in Google Drive; cache them in src/premium/ so they're committed once.
  fs.mkdirSync(PREMIUM_DIR, { recursive: true });
  const grab = async (id) => {
    if (!/^[A-Za-z0-9_-]{10,}$/.test(id)) return "";
    const file = path.join(PREMIUM_DIR, id + ".jpg");
    if (!fs.existsSync(file)) {
      try {
        const res = await fetch(`https://drive.google.com/uc?export=download&id=${id}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (!res.ok || buf.length < 2000 || !/^image\//.test(res.headers.get("content-type") || "")) throw new Error("not an image");
        fs.writeFileSync(file, buf);
      } catch (e) { console.warn("Featured photo download failed", id, e.message); return ""; }
    }
    return `/assets/premium/${id}.jpg`;
  };
  if (r.logo_id) p.logo = await grab(r.logo_id.trim());
  for (const id of String(r.photo_ids || "").split(",").map(x => x.trim()).filter(Boolean).slice(0, 10)) { const u = await grab(id); if (u) p.photos.push(u); }
  if (!p.logo) p.logo = keepLogo;
  if (!p.photos.length) p.photos = keepPhotos;
}
const sheetEvents = await sheet("Events");
for (const r of sheetEvents) {
  if (!r.event_name || !r.start_date) continue;
  events.push({ slug: slugify(r.event_name + "-" + r.start_date), title: r.event_name, start: r.start_date, end: r.end_date || r.start_date, venue: r.venue || "", address: r.address || "", desc: r.description || "", url: r.link || "" });
}
const todayISO = BUILD_DATE;
events = events.filter(e => (e.end || e.start) >= todayISO).sort((a, b) => a.start.localeCompare(b.start));
// Rule: every event shows an image. Use its own, else a themed fallback from src/events/.
const EVENT_FALLBACK = [[/christmas|holiday|santa|carol|nativity|eve service/i, "tree.jpg"], [/menorah|hanukkah|chanukah/i, "menorah.jpg"], [/light/i, "lights.jpg"], [/skat|ice/i, "ice.jpg"], [/market|vendor|craft|maker/i, "market.jpg"], [/jazz|concert|music|symphony|band|choir|messiah|quartet|trio/i, "jazz.jpg"]];
events.forEach(e => { if (e.image && fs.existsSync(path.join(SRC, e.image.replace("/assets/", "")))) return; const t = e.title + " " + (e.desc || ""); const hit = EVENT_FALLBACK.find(([re]) => re.test(t)); e.image = "/assets/events/" + (hit ? hit[1] : "festival.jpg"); });

const CATS = [
  { id: "restaurants", label: "Restaurants", blurb: "Dining, cafes, takeout" },
  { id: "things-to-do", label: "Things to do", blurb: "Entertainment, family fun" },
  { id: "parks", label: "Parks and trails", blurb: "Monon Greenway, parks, trails" },
  { id: "arts", label: "Arts and history", blurb: "Museums, music, culture" },
  { id: "shopping", label: "Shopping", blurb: "Main Street, City Center, boutiques" },
  { id: "nearby", label: "Nearby day trips", blurb: "Within a short drive" },
  { id: "home", label: "Home services", blurb: "HVAC, plumbing, lawn" },
  { id: "health", label: "Health and medical", blurb: "Doctors, dentists, urgent care" },
  { id: "realestate", label: "Real estate", blurb: "Agents, teams, brokerages" },
  { id: "pets", label: "Pets and vets", blurb: "Veterinarians and pet care" },
  { id: "fitness", label: "Fitness and gyms", blurb: "Gyms, Pilates, yoga, studios" },
  { id: "beauty", label: "Beauty and spas", blurb: "Salons, nails, med spas" },
  { id: "kids", label: "Kids and classes", blurb: "Gymnastics, music, martial arts" },
  { id: "schools", label: "Schools", blurb: "Public, private and preschool" },
  { id: "services", label: "Local services", blurb: "Everything else" }
];
const catLabel = (id) => (CATS.find(c => c.id === id) || { label: "Local" }).label;
const fmtDate = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
const fmtShort = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dateChip = (e, yr) => { const d = new Date(e.start + "T12:00:00"); const mon = d.toLocaleDateString("en-US", { month: "short" }); return `<b>${d.getDate()}</b><small>${mon}${yr ? " " + d.getFullYear() : ""}</small>`; };
const evWhen = (e) => fmtDate(e.start) + (e.end && e.end !== e.start ? " to " + fmtDate(e.end) : "");
const mapsLink = (p) => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(p.name + " " + (p.address || "Carmel, IN"));

// ---------- Shared chrome ----------
const logoSymbol = read("assets/logo-symbol.svg");
const sprite = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${logoSymbol}</svg>`;
const logo = (light) => `<a class="brand" href="/" aria-label="Carmel List home"><span class="logo-tile${light ? " logo-tile-light" : ""}"><svg width="40" height="40" viewBox="0 0 64 64"><use href="#logo"/></svg></span><span class="brand-name">Carmel List<span>Carmel, Indiana</span></span></a>`;

const NAV = [["/blog/", "News"], ["/directory/", "Directory"], ["/restaurants/", "Eat and Drink"], ["/services/", "Services"], ["/things-to-do/", "Things to Do"], ["/events/", "Events"], ["/jobs/", "Jobs"], ["/advertise/", "Advertise"]];

// ---------- Sponsors: not used on CarmelList (no ad slots on this site) ----------
const sponsorBar = "", sponsorRails = "", sponsorShowcase = "";
const sponsor = () => "";
const newsletter = ""; // email signup removed for now

const footer = `
<footer>
  <div class="wrap">
    <div class="foot">
      <div class="foot-brand">${logo(true)}<p>An independent local guide to Carmel, Indiana, serving 46032, 46033 and the rest of Carmel and Clay Township.</p></div>
      <div><h2 class="foot-h">Read</h2><ul><li><a href="/blog/">News and guides</a></li><li><a href="/events/">Events</a></li><li><a href="/jobs/">Local jobs</a></li><li><a href="/things-to-do/">Things to do</a></li><li><a href="/directory/?cat=parks">Parks and trails</a></li></ul></div>
      <div><h2 class="foot-h">Find</h2><ul><li><a href="/restaurants/">Restaurants</a></li><li><a href="/directory/?cat=shopping">Shopping</a></li><li><a href="/services/">Local services</a></li><li><a href="/directory/">Full directory</a></li></ul></div>
      <div><h2 class="foot-h">Popular guides</h2><ul><li><a href="/arts-and-design-district/">Arts &amp; Design District guide</a></li><li><a href="/carmel-city-center/">Carmel City Center guide</a></li><li><a href="/areas/">Carmel by area</a></li><li><a href="/directory/?cat=health">Health and medical</a></li><li><a href="/directory/?cat=schools">Schools</a></li></ul></div>
      <div><h2 class="foot-h">Work with us</h2><ul><li><a href="/add-your-business/">Add your business</a></li><li><a href="/jobs/post/">Post a job</a></li><li><a href="/submit-event/">Submit an event</a></li><li><a href="/advertise/">Advertise</a></li><li><a href="/about/">About</a></li><li><a href="/contact/">Contact</a></li></ul></div>
    </div>
    <div class="legal"><span>&copy; <span id="yr">${new Date().getFullYear()}</span> Carmel List. Independent and not affiliated with the City of Carmel.</span><span><a href="mailto:${MAIL}">${MAIL}</a> &nbsp; <a href="/privacy/">Privacy</a> &nbsp; <a href="/terms/">Terms</a> &nbsp; <a href="/photo-credits/">Photo credits</a> &nbsp; <a href="/contact/">Contact</a> &nbsp; <a href="/about/">About</a></span></div>
  </div>
</footer>`;

const HOME_ICONS = {
  eat: '<path d="M7 3v8a2 2 0 0 0 2 2v8M5 3v5m4-5v5M17 3c-2 2-3 4-3 7h3v11"/>', fun: '<path d="M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6-5.3-3-5.3 3 1.1-6L3.4 9.4l6-.8z"/>',
  park: '<path d="M12 3l5 7h-3l4 6H6l4-6H7zM12 16v5"/>', shop: '<path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2"/>', home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  health: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>', beauty: '<path d="M12 3c2 3 4 5 4 8a4 4 0 0 1-8 0c0-3 2-5 4-8zM8 20h8"/>',
  more: '<circle cx="6" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="18" cy="12" r="1.5"/>', cal: '<path d="M5 6h14v14H5zM5 10h14M9 4v4m6-4v4"/>',
  pin: '<path d="M12 21s-6-6-6-11a6 6 0 0 1 12 0c0 5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>', srch: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>'
};
const tabbar = (urlPath) => { const ic = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HOME_ICONS[k]}</svg>`; const t = [["/", "home", "Home"], ["/restaurants/", "eat", "Eat"], ["/events/", "cal", "Events"], ["/areas/", "pin", "Areas"], ["/directory/", "srch", "Search"]]; return `<nav class="tabbar" aria-label="Quick links">${t.map(x => `<a href="${x[0]}"${(x[0] === "/" ? urlPath === "/" : urlPath.startsWith(x[0])) ? ' class="on" aria-current="page"' : ""}>${ic(x[1])}${x[2]}</a>`).join("")}</nav>`; };

function layout({ title, description, urlPath, body, jsonld = [], ogType = "website", noindex = false, article = null, image = "", sponsors = true, bodyClass = "" }) {
  const ogImg = image ? SITE + image : SITE + "/assets/og.jpg";
  const canonical = SITE + urlPath;
  const org = { "@context": "https://schema.org", "@type": "Organization", "@id": SITE + "/#org", name: "Carmel List", url: SITE + "/", logo: SITE + "/assets/icon-512.png", areaServed: { "@type": "City", name: "Carmel, Indiana" } };
  const ld = [org, ...jsonld].map(o => `<script type="application/ld+json">${JSON.stringify(o)}</script>`).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
${noindex ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index, follow, max-image-preview:large">'}
<meta property="og:site_name" content="Carmel List">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${ogImg}">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${ogImg}">
${article ? `<meta property="article:published_time" content="${article.published}">\n<meta property="article:modified_time" content="${article.updated}">` : ""}
<meta name="theme-color" content="#150F24">
<meta name="geo.region" content="US-IN">
<meta name="geo.placename" content="Carmel">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="alternate" type="application/rss+xml" title="Carmel List" href="/feed.xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,400;6..72,500;6..72,600&family=Public+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/site.css?v=${ASSET_V}">
${ld}
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}>
${sprite}
<a class="sr" href="#main">Skip to content</a>
<header class="site"><div class="wrap">
  ${logo(false)}
  <form class="hsearch" role="search" action="/directory/" method="get"><label><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg><span class="sr">Search Carmel</span><input name="q" type="search" placeholder="Search Carmel..." autocomplete="off"></label></form>
  <nav class="main" id="mainnav" aria-label="Main">${NAV.map(([h, l]) => `<a href="${h}"${h === "/advertise/" ? ' class="nav-ad"' : ""}${urlPath.startsWith(h) ? ' aria-current="page"' : ""}>${l}</a>`).join("")}</nav>
  <a class="btn btn-primary header-cta" href="/add-your-business/">Add your business</a>
  <button class="menu-toggle" aria-expanded="false" aria-controls="mainnav">Menu</button>
</div></header>
${sponsors ? sponsorBar + "\n" + sponsorRails : ""}
<main id="main">
${body}
</main>
${sponsors ? sponsorShowcase : ""}
${footer}
${tabbar(urlPath)}
<script src="/assets/config.js?v=${ASSET_V}"></script>
<script src="/assets/main.js?v=${ASSET_V}" defer></script>
</body>
</html>`;
}

const crumbsHTML = (items) => `<nav class="crumbs" aria-label="Breadcrumb">${items.map((it, i) => (i < items.length - 1 ? `<a href="${it[1]}">${esc(it[0])}</a><span aria-hidden="true">/</span>` : `<span aria-current="page">${esc(it[0])}</span>`)).join("")}</nav>`;
const crumbsLD = (items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it[0], item: SITE + it[1] })) });
// Page headers use a soft, grainy palette gradient (src/static/asset-hero.jpg) unless a page has its own image.
const HERO_DEFAULT = "/assets/hero.jpg";
const pageHead = (crumbs, h1, sub, extra = "", img = "") => { img = img || (fs.existsSync(path.join(SRC, "static/asset-hero.jpg")) ? HERO_DEFAULT : ""); return `
<section class="page-head${img ? " has-img" : ""}">${img ? `<div class="ph-bg" style="background-image:url(${img})" aria-hidden="true"></div>` : ""}
  <div class="wrap">${crumbsHTML(crumbs)}<h1>${h1}</h1>${sub ? `<p>${sub}</p>` : ""}${extra}</div>
</section>`; };

// Area (neighborhood) pages: every area with 3+ listings gets /areas/<slug>/. The Arts & Design District and Carmel City Center also have full guides.
const areaName = (a) => String(a || "").replace(/^nearby - /i, "").replace(/ \(nearby\)$/i, "").trim();
const AREA_COUNTS = {}; places.forEach(p => { const a = areaName(p.area); if (a) AREA_COUNTS[a] = (AREA_COUNTS[a] || 0) + 1; });
const areaUrl = (a) => { const n = areaName(a); if (!n) return ""; return AREA_COUNTS[n] >= 3 ? `/areas/${slugify(n)}/` : ""; };
// Areas that also have a full district guide: area name -> guide URL key.
const AREA_DISTRICT = { "Arts & Design District": "arts-and-design-district", "Carmel City Center": "carmel-city-center" };
// Gradient tiles (src/static/asset-grad-N.jpg) used where an area has no photo of its own.
const gradImg = (i) => `/assets/grad-${(i % 4) + 1}.jpg`;
// Header photo for an area page, if one exists: src/covers/area-<slug>.jpg
// Real photos of real places live in src/photos/<key>.jpg (page headers, 1600x900) and <key>-tile.jpg (tiles, 800x450). All are
// freely licensed, cropped, blurred and tinted; every one must have an entry in src/data/photo-credits.json (shown on /photo-credits/).
const photo = (key, tile = false) => { const f = `photos/${key}${tile ? "-tile" : ""}.jpg`; return key && fs.existsSync(path.join(SRC, f)) ? "/assets/" + f : ""; };
const areaImg = (a, tile = false) => { const n = areaName(a); const f = `area-${slugify(n)}`; return n && fs.existsSync(path.join(SRC, "covers", f + ".jpg")) ? `/assets/covers/${f}.jpg` : photo(slugify(n), tile); };
// Every listing gets a photo: its own Featured photo, a landmark photo, or a category photo from src/types/<key>.jpg
const TYPE_RULES = [
  [/hvac|heating|air cond/i, "hvac"], [/plumb/i, "plumber"], [/electric/i, "electrician"], [/roof/i, "roofer"], [/mover|moving/i, "movers"], [/tree|stump/i, "tree"], [/pool/i, "pool"], [/garage door|overhead door/i, "garage"], [/landscap|lawn/i, "landscaping"], [/handyman/i, "handyman"], [/carpet/i, "carpet"], [/clean|maid/i, "cleaning"], [/paint(?!.*pottery)/i, "painter"], [/pest/i, "pest"], [/remodel|construction|design and/i, "remodel"], [/auto|collision|car |detailing|tire/i, "auto"],
  [/\bvet\b|veterinar|animal/i, "vet"], [/orthodont/i, "orthodontist"], [/dentist|dental|smile|implant/i, "dentist"], [/eye|optom|vision/i, "eye"], [/pediatric(?!.*dent)|pediatrician/i, "pediatrician"], [/urgent/i, "urgentcare"], [/derma/i, "dermatology"], [/physical therapy|spine|orthop/i, "pt"], [/senior|assisted|memory care|55\+/i, "senior"], [/chiro/i, "chiro"], [/counsel|therap/i, "counseling"], [/hospital(?!.*animal)|medical campus/i, "hospital"], [/primary care|ob\/gyn|medical|clinic|doctor/i, "doctor"], [/\bENT\b/, "doctor"],
  [/groom|dog wash/i, "groomer"], [/daycare|boarding|pet resort|pet lodge/i, "dogcare"], [/real estate|brokerage|realty/i, "realestate"],
  [/yoga/i, "yoga"], [/pilates/i, "pilates"], [/martial|bjj|karate|taekwondo|jiu/i, "martialarts"], [/gym(?!nast)|fitness|training|strength|ymca|athletic club|boxing|recovery|crossfit/i, "gym"],
  [/barber/i, "barber"], [/nail|mani/i, "nails"], [/med ?spa/i, "medspa"], [/spa|wax|float|lash/i, "spa"], [/salon|hair/i, "salon"],
  [/tutor|learning|brains|kumon/i, "tutoring"], [/live music|jazz/i, "jazz"], [/music|rock/i, "music"], [/dance|ballet/i, "dance"], [/gymnast|acrobat/i, "gymnastics"], [/play|slime|museum.*child|children/i, "playpark"], [/preschool|montessori/i, "preschool"], [/high school/i, "highschool"], [/school|academy|elementary|middle/i, "school"],
  [/amphithea|concert/i, "concert"], [/law|attorney|legal/i, "law"], [/event venue|venue|wedding/i, "venue"], [/insurance|financ|account|tax|cpa|wealth|marketing|seo|it services|passport|agency/i, "office"],
  [/hotel|inn\b|suites/i, "hotel"], [/escape/i, "escape"], [/amphithea|concert/i, "concert"], [/movie|cinema|theat(er|re)(?!.*ballet)/i, "movies"], [/golf/i, "golf"], [/jazz|live music/i, "jazz"], [/market|food truck/i, "market"], [/arcade|entertainment|game|family fun|bowling|skydiv|trampoline|air sports/i, "arcade"],
  [/dog park/i, "dogpark"], [/trail|greenway|loop/i, "trail"], [/farm/i, "farm"], [/park/i, "park"],
  [/historic|memorial|walking tour/i, "historic"], [/pottery|fired up/i, "pottery"], [/museum|arts center/i, "museum"], [/gallery|art/i, "gallery"],
  [/grocery|italian market|food market/i, "grocery"], [/florist|flower/i, "florist"], [/mall|district/i, "mall"], [/book/i, "books"], [/wine/i, "wine"], [/record|vinyl/i, "records"], [/outdoor|athletic|activewear|pickleball|outfitter|lululemon/i, "outdoor"], [/boutique|clothing|apparel|menswear|gifts|decor|furnish|antique|hardware|electronics|tea shop/i, "boutique"]
];
const FOOD_RULES = [
  [/ramen/i, "ramen"], [/sushi|japanese/i, "sushi"], [/korean/i, "korean"], [/thai|malaysian|vietnam/i, "thai"], [/chinese|sichuan|dumpling/i, "chinese"], [/indian/i, "indian"], [/persian|middle eastern|mediterranean|greek|turkish/i, "persian"], [/mexican|tex-mex|latin|taco|spanish/i, "mexican"], [/steak/i, "steak"], [/seafood|cajun|oyster/i, "seafood"], [/pizza/i, "pizza"], [/italian/i, "italian"], [/bbq|barbecue/i, "bbq"], [/burger|wings/i, "burger"], [/boba|bubble tea/i, "boba"], [/bakery|bagel|donut|biscuit/i, "bakery"], [/dessert|ice cream|chocolate|cake|cookie|macaron|fudge|pop/i, "dessert"], [/coffee|cafe|espresso/i, "coffee"], [/brunch|breakfast/i, "brunch"], [/juice|healthy|salad|bowl/i, "healthy"], [/southern/i, "southern"], [/brew/i, "brewery"], [/american|comfort|diner|grill|gastropub|tavern|kitchen/i, "american"], [/bar|tavern|pub|cocktail/i, "bar"]
];
const LANDMARK_IMG = {};
const typeKey = (p) => { const t = [p.type, p.cuisine, p.name].filter(Boolean).join(" "); if (p.cat === "restaurants" || p.cuisine) { for (const [re, k] of FOOD_RULES) if (re.test(p.type + " " + (p.cuisine || ""))) return k; } for (const [re, k] of TYPE_RULES.concat(FOOD_RULES)) if (re.test(p.type + " " + (p.cuisine || ""))) return k; for (const [re, k] of TYPE_RULES.concat(FOOD_RULES)) if (re.test(t)) return k; return p.cat === "restaurants" ? "american" : p.cat === "shopping" ? "boutique" : p.cat === "parks" ? "park" : p.cat === "home" ? "handyman" : p.cat === "health" ? "doctor" : "office"; };
const listingImg = (p) => { if (p.photos && p.photos[0]) return p.photos[0]; if (LANDMARK_IMG[p.slug] && fs.existsSync(path.join(SRC, LANDMARK_IMG[p.slug]))) return "/assets/" + LANDMARK_IMG[p.slug]; return ""; };
const areaLink = (a, fallback = "Carmel") => { const u = areaUrl(a); const label = esc(a || fallback); return u ? `<a class="area-link" href="${u}">${label}</a>` : label; };
const listingCard = (p) => `
<article class="listing${p.sponsored ? " sponsored" : ""}${p.premium ? " premium" : ""}" data-cat="${p.cat}" data-search="${esc((p.name + " " + p.type + " " + (p.cuisine || "") + " " + p.desc + " " + (p.area || "") + " " + catLabel(p.cat)).toLowerCase())}">
  <div class="listing-top"><span>${esc(p.type)}</span>${p.premium ? '<span class="pill feat">Featured</span>' : p.sponsored ? '<span class="pill spons">Sponsored</span>' : p.verified ? '<span class="pill ver">Verified</span>' : ""}</div>${listingImg(p) ? `<a class="listing-ph" href="/places/${p.slug}/" tabindex="-1" aria-hidden="true"><img class="listing-photo" src="${listingImg(p)}" alt="" loading="lazy" width="720" height="405"></a>` : ""}
  <h3 class="h4"><a href="/places/${p.slug}/">${esc(p.name)}</a></h3>
  <p>${esc(p.desc)}</p>
  <div class="meta"><span>${areaLink(p.area)}</span><a href="/places/${p.slug}/">Details</a></div>
</article>`;

const postCard = (p) => `
<article class="post-card">
  <a class="thumb" href="/blog/${p.slug}/" aria-label="${esc(p.h1)}">${coverImg(p) || '<svg viewBox="0 0 64 64" aria-hidden="true"><use href="#logo"/></svg>'}</a>
  <div class="pad"><div class="tag">${esc(p.category)}</div><h3><a href="/blog/${p.slug}/">${esc(p.h1)}</a></h3><p>${esc(p.description)}</p><div class="byline">${fmtDate(p.published)} &middot; ${p.readMins} min read</div></div>
</article>`;

const coverFile = (p) => fs.existsSync(path.join(SRC, "covers", p.slug + ".jpg")) ? `/assets/covers/${p.slug}.jpg` : "";
const coverImg = (p, eager) => coverFile(p) ? `<img src="${coverFile(p)}" alt="${esc(p.coverAlt || p.h1)}" ${eager ? 'fetchpriority="high"' : 'loading="lazy"'} width="1600" height="900">` : "";
const pages = []; // for sitemap: [path, lastmod, priority]
const EXTRA_KEEP = []; // built pages kept out of the sitemap (noindex)
const add = (urlPath, html, priority = "0.7", lastmod = BUILD_DATE) => { write(urlPath === "/" ? "index.html" : urlPath.replace(/^\//, "") + "index.html", html); pages.push([urlPath, lastmod, priority]); };

const CAT_TILE_IMG = { restaurants: "types/italian.jpg", "things-to-do": "types/arcade.jpg", parks: "types/trail.jpg", shopping: "types/boutique.jpg", home: "types/hvac.jpg", health: "types/doctor.jpg", beauty: "types/salon.jpg" };
// ---------- Jobs data (pages are built further down) ----------
const JOB_CITIES = ["Carmel", "Fishers", "Westfield", "Zionsville", "Noblesville"];
const JOB_CITY_TEXT = {
  "Carmel": "Carmel's job base runs from the office and medical buildings along the Meridian Street corridor, including IU Health North Hospital and Ascension St. Vincent Carmel, to Carmel Clay Schools, city government and the restaurants and shops of the Arts & Design District, Carmel City Center and Clay Terrace.",
  "Fishers": "Fishers, just east of Carmel in Hamilton County, is served by Hamilton Southeastern Schools and has a mix of school, healthcare, retail and restaurant employers.",
  "Westfield": "Westfield, Carmel's northern neighbor, is home to Westfield Washington Schools and the Grand Park Sports Campus, along with retail and restaurant jobs.",
  "Zionsville": "Zionsville, west of Carmel in Boone County, has school jobs with Zionsville Community Schools plus shops, restaurants and offices around its village center.",
  "Noblesville": "Noblesville, the Hamilton County seat northeast of Carmel, has school jobs with Noblesville Schools along with county government, healthcare and retail employers."
};
const jobsData = { jobs: (fs.existsSync(path.join(SRC, "data/jobs.json")) ? json("data/jobs.json") : []).map(j => ({ ...j, evergreen: true, slug: j.slug || slugify(`${j.title} ${j.company} ${j.city}`), posted: j.verified_on || BUILD_DATE, description: [j.summary, j.pay ? "Pay: " + j.pay : ""].filter(Boolean).join("\n") })) };
const paidJobs = (fs.existsSync(path.join(SRC, "data/jobs-paid.json")) ? json("data/jobs-paid.json") : []).filter(j => !j.expires || j.expires >= todayISO).map(j => ({ ...j, featured: true, slug: j.slug || slugify(`${j.title} ${j.company} ${j.city}`) }));
const allJobs = [...paidJobs, ...(jobsData.jobs || []).filter(j => !paidJobs.some(p => p.url === j.url))]
  .filter(j => JOB_CITIES.includes(j.city))
  .sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || String(b.posted).localeCompare(String(a.posted)));
const jobWhen = (j) => j.evergreen ? "Always hiring" : jobAgo(j.posted);
const jobAgo = (d) => { const days = Math.max(0, Math.round((Date.parse(todayISO) - Date.parse(d)) / 864e5)); return days === 0 ? "Posted today" : days === 1 ? "Posted yesterday" : days < 30 ? `Posted ${days} days ago` : `Posted ${new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`; };
const jobCard = (j) => `<article class="job${j.featured ? " job-feat" : ""}" data-city="${esc(j.city)}" data-cat="${esc(j.category)}" data-q="${esc((j.title + " " + (j.more_roles || []).map(r => r.title).join(" ") + " " + j.company + " " + j.category + " " + j.department).toLowerCase())}">
  <div class="job-top"><span class="job-co">${esc(j.company)}</span>${j.featured ? '<span class="pill feat">Featured</span>' : ""}</div>
  <h3 class="job-t"><a href="/jobs/${j.slug}/">${esc(j.title)}</a></h3>${(j.more_roles || []).length ? `
  <p class="job-also">Also hiring: ${j.more_roles.map(r => esc(r.title)).join(", ")}</p>` : ""}
  <p class="job-meta"><span>${esc(j.city)}, IN</span>${j.type ? `<span>${esc(j.type)}</span>` : ""}<span>${esc(j.category)}</span><span>${jobWhen(j)}</span></p>
</article>`;
// Tidy empty state for the news and guides sections until the first posts are published.
const EMPTY_GUIDES = `<div class="empty-state"><h3>The first Carmel guides are on the way</h3><p>We are writing our first local guides now. In the meantime, the directory already covers ${places.length} restaurants, shops, services and places to go.</p><div class="empty-links"><a class="btn btn-primary" href="/directory/">Browse the directory</a><a class="btn btn-ghost" href="/restaurants/">Restaurants</a><a class="btn btn-ghost" href="/things-to-do/">Things to do</a><a class="btn btn-ghost" href="/arts-and-design-district/">Arts &amp; Design District guide</a><a class="btn btn-ghost" href="/carmel-city-center/">Carmel City Center guide</a></div></div>`;
// ---------- Home ----------
{
  const featured = places.filter(p => p.featured).slice(0, 9);
  const counts = Object.fromEntries(CATS.map(c => [c.id, places.filter(p => p.cat === c.id).length]));
  const lead = posts[0], minis = posts.slice(1, 3), rest = posts.slice(3, 9);
  const hi = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HOME_ICONS[k]}</svg>`;
  const cv = (slug) => fs.existsSync(path.join(SRC, "covers", slug + ".jpg")) ? `/assets/covers/${slug}.jpg` : "";
  const heroImg = photo("home-hero") || (fs.existsSync(path.join(SRC, "static/asset-hero.jpg")) ? HERO_DEFAULT : ""); // blurred Palladium photo, else the grainy palette gradient
  const heroArt = fs.existsSync(path.join(SRC, "assets/hero-art.html")) ? read("assets/hero-art.html").trim() : ""; // roundabout and skyline artwork (CSS in extra.css)
  const homeCats = [["eat", "Restaurants", "restaurants"], ["fun", "Things to do", "things-to-do"], ["park", "Parks and trails", "parks"], ["shop", "Shopping", "shopping"], ["home", "Home services", "home"], ["health", "Health", "health"], ["beauty", "Beauty and spas", "beauty"]].filter(c => counts[c[2]]);
  const homeAreas = [["Arts & Design District", "/arts-and-design-district/", "Galleries, Main Street dining"], ["Carmel City Center", "/carmel-city-center/", "Shops, the Palladium, Carter Green"], ["Midtown Carmel", "/areas/midtown-carmel/", "Monon Boulevard and the plaza"], ["Clay Terrace", "/areas/clay-terrace/", "Open-air shopping and dining"]];
  const paid = places.filter(p => p.premium);
  const newest = [...posts].sort((x, y) => y.published.localeCompare(x.published));
  const withCover = newest.filter(p => coverFile(p));
  const hLead = withCover[0], hSide = withCover.slice(1, 5), hMore = newest.filter(p => p !== hLead && !hSide.includes(p)).slice(0, 6);
  const evCard = (e) => { const d = new Date(e.start + "T12:00:00"); return `<a class="m-ev" href="/events/#${e.slug}"><div class="ph">${e.image ? `<img src="${e.image}" alt="" loading="lazy" width="400" height="300">` : ""}<div class="d"><i>${d.toLocaleDateString("en-US", { month: "short" })}</i><b>${d.getDate()}</b></div></div><div class="tx"><strong>${esc(e.title)}</strong><small>${hi("pin")}${esc(e.venue || "Carmel")}</small></div></a>`; };
  const body = `
<section class="m-hero"${heroImg ? ` style="background-image:url(${heroImg})"` : ""}>${heroArt}<div class="wrap"><div class="m-kicker">Carmel, Indiana</div>
  <h1>Find the best of Carmel</h1>
  <p>${places.length}+ restaurants, shops and local businesses across Carmel, IN, from Main Street to Clay Terrace.</p>
  <form class="m-search" role="search" action="/directory/" method="get"><label>${hi("srch")}<span class="sr">Search</span><input name="q" type="search" placeholder="Search sushi, plumbers, parks..."></label><button type="submit">Search</button></form>
  <div class="m-chips"><a class="hot" href="/restaurants/">Restaurants</a><a href="/arts-and-design-district/">Arts &amp; Design District</a><a href="/carmel-city-center/">City Center</a><a href="/things-to-do/">Things to do</a><a href="/services/">Local services</a><a href="/events/">Events</a></div>
</div></section>

<nav class="m-jump" aria-label="On this page"><div class="wrap">${events.length ? `<a href="#events">This week</a>` : ""}<a href="#directory">Directory</a><a href="#areas">Areas</a><a href="#featured">Featured</a><a href="/jobs/">Jobs</a><a href="#news">Guides</a><a href="/events/">Events calendar</a><a href="/add-your-business/">Add your business</a></div></nav>

${events.length ? `<section class="m-sec" id="events"><div class="wrap"><div class="m-head"><h2>Happening this week</h2><a href="/events/">All events</a></div><div class="m-row">${events.slice(0, 4).map(evCard).join("")}</div></div></section>` : ""}

<section class="m-sec" id="directory"><div class="wrap"><div class="m-head"><h2>Browse the directory</h2><a href="/directory/">See all ${places.length}</a></div>
  <div class="m-cats">${homeCats.map(c => { const im = CAT_TILE_IMG[c[2]]; const has = im && fs.existsSync(path.join(SRC, im)); return `<a class="m-cat${has ? " ph" : ""}" href="${c[2] === "restaurants" ? "/restaurants/" : c[2] === "things-to-do" ? "/things-to-do/" : c[2] === "home" ? "/services/" : "/directory/?cat=" + c[2]}">${has ? `<img src="/assets/${im}" alt="" loading="lazy" width="400" height="300">` : ""}<i>${hi(c[0])}</i><strong>${c[1]}</strong><span>${counts[c[2]]} places</span></a>`; }).join("")}<a class="m-cat all" href="/directory/"><i>${hi("more")}</i><strong>All categories</strong><span>${places.length} places</span></a></div>
</div></section>

<section class="m-sec" id="areas"><div class="wrap"><div class="m-head"><h2>Explore by area</h2><a href="/areas/">All areas</a></div>
  <div class="m-areas">${homeAreas.map((a, n) => `<a class="m-ar${n ? "" : " big"}" href="${a[1]}"><img src="${areaImg(a[0], true) || gradImg(n)}" alt="" loading="lazy" width="800" height="450"><div><strong>${esc(a[0])}</strong><span>${a[2]}</span></div></a>`).join("")}<a class="m-ar all" href="/areas/"><div><strong>Old Meridian, Home Place, Village of WestClay and more</strong></div></a></div>
</div></section>

<section class="m-sec alt" id="featured"><div class="wrap"><div class="m-head"><h2>Featured local businesses</h2><a href="/advertise/#featured-spots">Get Featured</a></div>
  <div class="m-row">${paid.slice(0, 4).map(p => `<a class="m-fc paid" href="/places/${p.slug}/">${p.photos && p.photos[0] ? `<img src="${p.photos[0]}" alt="${esc(p.name)}" loading="lazy">` : `<span class="m-fc-ph" aria-hidden="true">${esc(p.name)}</span>`}<span class="bd">&#9733; Featured customer</span><strong>${esc(p.name)}</strong><span>${esc(p.type)} &middot; ${esc(p.area || "Carmel")}</span></a>`).join("")}${[["Open spot", "Your business here", "Be the first name Carmel locals see", ["Top of your category", "Photos and logo", "Link to your website"], "Claim this spot &middot; $19/mo"], ["Front page", "Front page placement", "One of only four featured spots", ["Featured badge everywhere", "Book now button", "Deals and specials box"], "Get featured &middot; $19/mo"], ["Lifetime option", "Pay once, stay featured", "One $49 payment, no monthly bill", ["Pinned above free listings", "Up to 10 photos", "Longer write-up"], "Go lifetime &middot; $49 once"], ["Stand out", "More than a listing", "Show Carmel what makes you different", ["Mentions in local guides", "Social links", "Usually live within the hour"], "See what you get"]].slice(Math.min(4, paid.length)).map(o => `<a class="m-fc you" href="/advertise/#featured-spots"><span class="you-plus" aria-hidden="true">+</span><span class="bd">${o[0]}</span><strong>${o[1]}</strong><span class="you-sub">${o[2]}</span><ul class="you-perks">${o[3].map(x => `<li>${x}</li>`).join("")}</ul><em>${o[4]}</em></a>`).join("")}</div>
</div></section>

${allJobs.length ? `<section class="m-sec" id="jobs"><div class="wrap"><div class="m-head"><h2>Hiring now in Carmel</h2><a href="/jobs/">See the job board</a></div><p class="m-sub">A helping hand for neighbors looking for work close to home, with openings from local businesses and employers that are always hiring.</p><div class="jobs-list jobs-home">${allJobs.slice(0, 6).map(jobCard).join("")}</div><div class="jobs-home-cta"><a class="btn btn-primary" href="/jobs/">Browse all jobs</a><a class="btn btn-gold-ghost" href="/jobs/post/">Hiring? Post a job</a></div></div></section>` : ""}

<section class="m-sec" id="news"><div class="wrap"><div class="m-head"><h2>${hLead ? "Latest from Carmel" : "Carmel guides"}</h2><a href="/blog/">All news and guides</a></div>
  ${hLead ? `<div class="m-news"><a class="m-ld" href="/blog/${hLead.slug}/"><div class="ph">${coverImg(hLead, false)}</div><div class="tg">${esc(hLead.category)}</div><h3>${esc(hLead.h1)}</h3><p>${esc(hLead.description)}</p></a>
  <div class="m-sd">${hSide.map(p => `<a href="/blog/${p.slug}/"><div class="ph">${coverImg(p)}</div><div><div class="tg">${esc(p.category)}</div><h4>${esc(p.h1)}</h4></div></a>`).join("")}</div></div>
  <ul class="m-more">${hMore.map(p => `<li><a href="/blog/${p.slug}/">${esc(p.h1)}</a><span>${fmtDate(p.published)}</span></li>`).join("")}</ul>` : EMPTY_GUIDES}
</div></section>

<section class="block equine" id="districts"><div class="wrap">
  <div class="sec-head"><h2>The Arts &amp; Design District and Carmel City Center</h2><a href="/things-to-do/">Things to do</a></div>
  <div class="eq-grid">
    <div class="countdown"><h3>Two walkable districts on the Monon</h3><p>The galleries, shops and restaurants of the Arts &amp; Design District line Main Street and Range Line Road. A short walk south through Midtown on the Monon Greenway, Carmel City Center gathers shops and dining around the Palladium and Carter Green.</p></div>
    <ul class="eq-links">
      <li><a href="/arts-and-design-district/">Arts &amp; Design District <span>Galleries and dining</span></a></li>
      <li><a href="/carmel-city-center/">Carmel City Center <span>Shops and the Palladium</span></a></li>
      <li><a href="/places/allied-solutions-center-for-the-performing-arts/">Center for the Performing Arts <span>Concerts and theater</span></a></li>
      <li><a href="/places/carmel-farmers-market/">Carmel Farmers Market <span>At Carter Green</span></a></li>
      <li><a href="/places/monon-greenway-carmel/">Monon Greenway <span>Walk or ride</span></a></li>
    </ul>
  </div>
</div></section>

<section class="block" id="realestate"><div class="wrap">
  <div class="sec-head"><h2>Living in Carmel</h2><a href="/areas/">Carmel by area</a></div>
  <div class="re-grid">
    <ul class="hoods">${["Arts & Design District", "Carmel City Center", "Midtown Carmel", "Old Meridian", "Home Place", "Village of WestClay", "East Carmel", "West Carmel"].map(h => `<li>${areaUrl(h) ? `<a href="${areaUrl(h)}">${esc(h)}</a>` : esc(h)}</li>`).join("")}</ul>
    <div>
      <div class="agent"><div><h3 class="h4" style="font-family:var(--serif);font-weight:500;font-size:24px;margin:0">The roundabout city</h3><p>Carmel has more roundabouts than any other city in the United States, a walkable downtown built around the arts, the Monon Greenway running through the middle of town and Carmel Clay Schools. Browse the directory by area to see what is close to home.</p><a class="btn btn-ghost" href="/areas/">Explore Carmel by area</a></div></div>
    </div>
  </div>
</div></section>
<div class="wrap">${sponsor()}</div>
${newsletter}`;
  add("/", layout({
    title: "Carmel List | Carmel, IN Restaurants, Things to Do, Events and Local Directory",
    description: "Carmel List is the local guide to Carmel, Indiana: restaurants, things to do, the Arts & Design District and Carmel City Center, events, jobs and a directory of local businesses.",
    urlPath: "/", body,
    jsonld: [{ "@context": "https://schema.org", "@type": "WebSite", "@id": SITE + "/#website", name: "Carmel List", url: SITE + "/", publisher: { "@id": SITE + "/#org" },
      potentialAction: { "@type": "SearchAction", target: SITE + "/directory/?q={search_term_string}", "query-input": "required name=search_term_string" } }]
  }), "1.0");
}

// Return the hours for one day ("closed", "11am-9pm") from a string like "Mon-Thu 11am-9pm; Fri-Sat 11am-10pm; Sun closed", or null.
const DAY_AB = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayHours = (hours, day) => {
  if (!hours || !/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Daily)/.test(hours) || /lunch|dinner|brunch|kitchen|bar |season|varies|appoint/i.test(hours)) return null;
  const di = DAY_AB.indexOf(day);
  for (const seg of hours.split(/;\s*|,\s*(?=(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b)/)) {
    const m = seg.match(/^(Daily|Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:-(Mon|Tue|Wed|Thu|Fri|Sat|Sun))?(?:,\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun))*\s+(.+)$/);
    if (!m) continue;
    const val = m[3].trim().replace(/\.$/, "");
    if (m[1] === "Daily") return val;
    const a = DAY_AB.indexOf(m[1]), b = m[2] ? DAY_AB.indexOf(m[2]) : a;
    const inRange = a <= b ? di >= a && di <= b : di >= a || di <= b;
    if (inRange && !/,/.test(seg.slice(0, seg.indexOf(" ")))) return /closed/i.test(val) ? "closed" : val;
  }
  return null;
};
// Day-by-day hours table and quick facts derived from the hours string.
const DAY_FULL = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
const weekHours = (hours) => { const rows = DAY_AB.map(d => [d, dayHours(hours, d)]); return rows.filter(r => r[1]).length >= 5 ? rows : null; };
const toMin = (t) => { const m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i); if (!m) return null; let h = +m[1] % 12 + (m[3].toLowerCase() === "pm" ? 12 : 0); return h * 60 + (+m[2] || 0); };
const hoursFacts = (rows) => {
  if (!rows) return null;
  let late = [], early = [], closed = [];
  for (const [d, v] of rows) {
    if (!v) continue;
    if (v === "closed") { closed.push(d); continue; }
    for (const rng of v.split(",")) {
      const [a, b] = rng.split("-").map(x => x && x.trim());
      const s = toMin(a), e = toMin(b);
      if (s != null && s <= 7 * 60 + 30) early.push(d);
      if (e != null && (e >= 21 * 60 + 30 || e <= 4 * 60)) late.push(d);
    }
  }
  return { late: [...new Set(late)], early: [...new Set(early)], closed };
};
const dayList = (ds) => ds.length === 7 ? "every day" : ds.map(d => DAY_FULL[d]).join(", ").replace(/, ([^,]*)$/, " and $1");
// Data summary and comparison table for directory-style pages.
function listDataBlock(list, h1) {
  if (list.length < 3 || list.length > 160) return "";
  const withHours = list.filter(p => weekHours(p.hours));
  const facts = withHours.map(p => hoursFacts(weekHours(p.hours)));
  const sunOpen = withHours.filter(p => { const v = dayHours(p.hours, "Sun"); return v && v !== "closed"; }).length;
  const late = facts.filter(f => f.late.length).length, early = facts.filter(f => f.early.length).length;
  const areas = {}; list.forEach(p => { const a = (p.area || "Carmel").replace(" (nearby)", ""); areas[a] = (areas[a] || 0) + 1; });
  const topAreas = Object.entries(areas).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const checked = list.map(p => p.checked).filter(Boolean).sort().pop();
  const stat = (n, label) => `<div class="data-stat"><b>${n}</b><span>${label}</span></div>`;
  const subject = h1.replace(/^(The best |Best |The )/i, "").replace(/ in Carmel, IN$/i, "");
  return `<section class="data-block">
    <h2>${esc(subject)} by the numbers</h2>
    <div class="data-stats">${stat(list.length, "listed")}${stat(list.filter(p => p.phone).length, "with a phone number")}${withHours.length ? stat(withHours.length, "with day-by-day hours") : ""}${sunOpen ? stat(sunOpen, "open on Sundays") : ""}${late ? stat(late, "open 9:30pm or later") : ""}${early ? stat(early, "open by 7:30am") : ""}</div>
    ${topAreas.length > 1 ? `<p class="data-note"><strong>Where they are:</strong> ${topAreas.map(([a, n]) => `${esc(a)} (${n})`).join(", ")}.</p>` : ""}
    <h3>Compare at a glance</h3>
    <div class="table-wrap"><table class="compare-table"><thead><tr><th>Name</th><th>Type</th><th>Area</th><th>Sunday</th><th>Phone</th></tr></thead><tbody>${list.map(p => { const v = dayHours(p.hours, "Sun"); return `<tr><td><a href="/places/${p.slug}/">${esc(p.name)}</a></td><td>${esc(p.type)}</td><td>${esc((p.area || "Carmel").replace(" (nearby)", ""))}</td><td>${v ? (v === "closed" ? "Closed" : esc(v)) : "&ndash;"}</td><td>${p.phone ? esc(p.phone) : "&ndash;"}</td></tr>`; }).join("")}</tbody></table></div>
    <p class="data-note">Sunday hours are shown where a business lists regular day-by-day hours; a dash means hours vary or are by appointment. ${checked ? `Details last checked ${new Date(checked + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}.` : ""} Spot an error? Email <a href="mailto:${MAIL}">${MAIL}</a></p>
  </section>`;
}
// ---------- Directory (all) ----------
function directoryPage({ urlPath, crumbs, h1, sub, title, description, list, showFilters = true, intro = "", heroImg = "" }) {
  if (heroImg && !fs.existsSync(path.join(SRC, heroImg.replace("/assets/", "")))) heroImg = "";
  list = [...list.filter(p => p.premium), ...list.filter(p => !p.premium)];
  const cats = CATS.filter(c => list.some(p => p.cat === c.id));
  const heroExtra = showFilters ? `<div class="search page-search"><label for="dir-q" style="flex:1;display:flex"><span class="sr">Search the directory</span><input id="dir-q" type="search" placeholder="Search by name, cuisine or type"></label><span class="page-search-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span></div>
  <div class="head-stats"><span><b>${list.length}</b> places</span>${cats.length > 1 ? `<span><b>${cats.length}</b> categories</span>` : ""}<span>Free to list</span></div>` : "";
  const body = pageHead(crumbs, h1, sub, heroExtra, heroImg) + `<div class="wrap">${sponsor()}</div>
<section class="wrap dir-body">
  ${intro}
  ${showFilters && cats.length > 1 ? `<div class="dir-tools">
  <div class="filters" role="group" aria-label="Filter by category"><button aria-pressed="true" data-f="all">All</button>${cats.map(c => `<button aria-pressed="false" data-f="${c.id}">${c.label}</button>`).join("")}</div></div>` : ""}${showFilters ? `
  <p class="count-note" id="count-note" role="status">${list.length} places</p>` : ""}
  <div class="listings" data-filter-grid>${list.map(listingCard).join("")}</div>
  ${listDataBlock(list, h1)}
  <div class="claim" style="margin-top:36px">Own a Carmel business that should be here? <a href="/add-your-business/">Add it to Carmel List for free</a>.</div>
</section>
<div class="wrap">${sponsor()}</div>${newsletter}`;
  const ld = [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "ItemList", name: h1, itemListElement: list.map((p, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE}/places/${p.slug}/`, name: p.name })) }];
  add(urlPath, layout({ title, description, urlPath, body, jsonld: ld }), "0.9");
}

directoryPage({
  heroImg: photo("city-center-drive"), urlPath: "/directory/", crumbs: [["Home", "/"], ["Directory", "/directory/"]],
  h1: "The Carmel, IN directory", sub: "Restaurants, parks, entertainment, shopping and local businesses across Carmel, Indiana.",
  title: "Carmel, IN Local Directory: Restaurants, Parks, Shopping and Businesses",
  description: "Browse Carmel, Indiana's local directory: restaurants, parks, entertainment, shopping, things to do and local businesses in 46032, 46033 and nearby.",
  list: places
});

const listIntro = (html) => `<div class="prose prose-narrow" style="margin-bottom:28px">${html}</div>`;
directoryPage({
  heroImg: photo("main-street"), urlPath: "/restaurants/", crumbs: [["Home", "/"], ["Restaurants", "/restaurants/"]],
  h1: "The best restaurants in Carmel, IN", sub: "Where Carmel eats, from Main Street date nights to City Center brunch and Midtown patios.",
  title: `Carmel Restaurants: Best Places to Eat in Carmel, IN (${new Date(BUILD_DATE).getFullYear()})`,
  description: `${places.filter(p => p.cat === "restaurants").length} Carmel restaurants with hours, phone numbers and websites: Arts & Design District, City Center, Midtown and Clay Terrace picks, from steakhouses and sushi to brunch and pizza.`,
  list: places.filter(p => p.cat === "restaurants"),
  intro: listIntro(`<p>Carmel's dining scene is centered on the <a href="/arts-and-design-district/">Arts &amp; Design District</a> along Main Street and on <a href="/carmel-city-center/">Carmel City Center</a>, with more along Monon Boulevard in <a href="/areas/midtown-carmel/">Midtown</a>, at <a href="/areas/clay-terrace/">Clay Terrace</a> and across the east and west sides of town. Below are the places locals search for most, and you can filter by name, cuisine or type.</p>`)
});
directoryPage({
  heroImg: photo("carmel-city-center"), urlPath: "/things-to-do/", crumbs: [["Home", "/"], ["Things to do", "/things-to-do/"]],
  h1: "Things to do in Carmel, IN", sub: "Parks and trails, live music and theater, family fun, shopping districts and easy day trips.",
  title: "Things to Do in Carmel, IN: Arts District, Parks, Concerts and Family Fun",
  description: "The best things to do in Carmel, Indiana: the Arts & Design District, Carmel City Center, the Monon Greenway, concerts at the Palladium, parks, family fun and shopping.",
  list: places.filter(p => p.cat !== "restaurants"),
  intro: listIntro(`<p>Carmel packs a lot into one city: browse the galleries of the <a href="/arts-and-design-district/">Arts &amp; Design District</a>, catch a show at the <a href="/places/allied-solutions-center-for-the-performing-arts/">Center for the Performing Arts</a> in <a href="/carmel-city-center/">Carmel City Center</a>, walk or ride the <a href="/places/monon-greenway-carmel/">Monon Greenway</a>, and spend an afternoon at <a href="/places/central-park-carmel/">Central Park</a> or <a href="/places/coxhall-gardens/">Coxhall Gardens</a>. For what's on, see our <a href="/events/">events calendar</a>.</p>`)
});


// Senior living comparison table for /services/senior-living/ (built from places with a care list).
function seniorGuide() {
  const H = (t) => `<h2 style="font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px">${t}</h2>`;
  const careText = (p) => (p.care ? p.care.join(" ") : p.type + " " + (p.desc || "")).toLowerCase();
  const list = places.filter(p => p.care || /senior living|assisted living|memory care|retirement|55\+|active adult/i.test(p.type)).sort((a, b) => (b.premium ? 1 : 0) - (a.premium ? 1 : 0) || a.name.localeCompare(b.name));
  if (list.length < 2) return "";
  const has = (p, re) => re.test(careText(p)) ? '<span aria-label="yes">&#10003;</span>' : '<span aria-label="no" style="color:var(--muted)">&ndash;</span>';
  const rows = list.map(p => `<tr><td><a href="/places/${p.slug}/">${esc(p.name)}</a></td><td>${has(p, /independent living|life plan/)}</td><td>${has(p, /assisted living/)}</td><td>${has(p, /memory care/)}</td><td>${p.area ? esc(areaName(p.area)) : "Carmel"}</td><td style="white-space:nowrap">${esc(p.phone || "")}</td></tr>`).join("");
  return H("Carmel senior living at a glance") + `<p>Every senior community we list in and around Carmel, side by side. Tap a name for details and directions, and confirm current care levels with the community.</p><div class="table-wrap"><table class="compare-table"><thead><tr><th>Community</th><th>Independent</th><th>Assisted</th><th>Memory care</th><th>Area</th><th>Phone</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + H("The main types of senior living, explained") + `<ul><li><strong>Independent living</strong> offers apartments or cottages with services such as meals, housekeeping, transportation and a full activity calendar, but no hands-on care.</li><li><strong>Assisted living</strong> adds daily help with things like bathing, dressing and medications, with staff on site around the clock.</li><li><strong>Memory care</strong> is a secured neighborhood with specially trained staff for people living with Alzheimer's disease or other dementia.</li><li><strong>Life plan communities</strong>, also called continuing care retirement communities, put several levels of care on one campus so residents can move between them as needs change.</li></ul><p>Many communities also offer <strong>respite stays</strong>, short stays of a few days to a few weeks after a hospital visit or while a family caregiver takes a break. Monthly costs vary widely by community, apartment size and care level, so ask each one for a written price sheet.</p>`;
}

const SERVICE_PAGES = [
  { slug: "hvac", guide: "<h2 style=\"font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px\">HVAC in Carmel: what to know</h2><p>Central Indiana asks a lot of a heating and cooling system: hot, humid summers, long stretches of furnace weather in winter and big swings in between. Most local companies recommend two tune-ups a year, one for the air conditioner in spring and one for the furnace in fall, plus regular filter changes.</p><p>When replacing a system, ask contractors about efficiency ratings, proper sizing for your home and any utility rebates that apply, and get at least two written quotes. Indiana does not issue a statewide license for heating and cooling contractors, so licensing and permits are handled locally. The City of Carmel's Building &amp; Code Services office can tell you what permit a replacement needs.</p>", faqs: [{"q": "How often should HVAC be serviced in Carmel?", "a": "Most companies recommend twice a year: an air conditioner tune-up in spring and a furnace check in fall. Change filters regularly in between."}, {"q": "Are HVAC contractors licensed by the State of Indiana?", "a": "No. Indiana licenses plumbers statewide, but heating and cooling contractors are regulated locally. Ask a company about its local registration, insurance and who pulls the permit."}], noun: "HVAC and AC Repair Companies", re: /\bac\b|air condition|hvac|heating|duct|furnace/i, blurb: "AC repair, furnace service, new system installation and maintenance plans", tips: ["Book maintenance in spring before the summer rush", "Ask about maintenance plans, which often include priority service", "Get a written quote and ask about efficiency ratings and utility rebates on new systems"] },
  { slug: "plumbers", guide: "<h2 style=\"font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px\">Plumbing in Carmel: what to know</h2><p>Carmel's housing ranges from older homes near Old Town to brand-new townhomes and condos, so local plumbers handle everything from aging supply lines and original water heaters to tankless installs in new builds. Water heaters, sump pumps, clogged main lines and running toilets are among the most common calls.</p><p>Plumbing is the one building trade Indiana licenses statewide. Plumbing contractors and journeyman plumbers are licensed by the Indiana Plumbing Commission through the Indiana Professional Licensing Agency, and you can check a license with the agency's free online Search and Verify tool. Confirm the company is insured, and get the trip fee and after-hours rates in writing before anyone is dispatched. In a leak emergency, shut off your main water valve first, then call.</p>", faqs: [{"q": "Do plumbers need a license in Indiana?", "a": "Yes. Indiana licenses plumbing contractors and journeyman plumbers through the Indiana Plumbing Commission, part of the Indiana Professional Licensing Agency. You can verify a license with the agency's free online search before hiring."}, {"q": "Do I need a permit to replace a water heater in Carmel?", "a": "Permit rules are set locally. Ask your plumber who will pull any required permit, or confirm with the City of Carmel's Building & Code Services office."}], noun: "Plumbers", re: /plumb|rooter/i, blurb: "drain cleaning, leaks, water heaters, sewer lines and emergency repairs", tips: ["Confirm the plumber holds an Indiana plumbing license and carries insurance", "Ask whether they charge a trip fee and whether after-hours rates apply", "For older homes, ask about repiping and water heater replacement options"] },
  { slug: "dentists", noun: "Dentists", re: /dent|orthodont|endodont|oral surg|implant/i, cats: ["health"], blurb: "family, pediatric and cosmetic dentistry, orthodontics and implants", tips: ["Call ahead to confirm your dental insurance is accepted", "Ask about new patient specials and emergency appointments", "Ask whether the practice offers an in-house savings plan if you do not have dental insurance"] },
  { slug: "veterinarians", noun: "Veterinarians", re: /veterin|vet\b|animal/i, cats: ["pets"], blurb: "vets, animal hospitals, specialty care and 24/7 emergency clinics", tips: ["Ask about after-hours and emergency options before you need them", "Bring vaccination and medical records to your first visit", "Know where the nearest emergency and specialty animal hospital is before you need it"] },
  { slug: "auto-repair", guide: "<h2 style=\"font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px\">Auto repair in Carmel: what to know</h2><p>Carmel drivers can choose from dealership service departments, national tire and service chains and independent shops, including some that focus on European makes. Indiana winters are hard on batteries, tires and brakes, and summer heat tests the air conditioning, so many drivers have those checked before each season turns.</p><p>Ask for a written estimate before work begins, ask whether the shop uses original or aftermarket parts, and check whether loaner cars or shuttle service are offered for longer jobs.</p>", faqs: [{"q": "Are there shops in Carmel that work on European cars?", "a": "Yes. Our Carmel listings include independent shops that specialize in European makes, alongside general repair and tire shops. Call ahead to confirm they work on your make."}], noun: "Auto Repair Shops", re: /auto|tire|car repair|brake/i, blurb: "auto repair, maintenance, tires, brakes and European specialists", tips: ["Ask for a written estimate before repairs begin", "Ask whether the shop specializes in your make", "Have the battery and tires checked before winter"] },
  { slug: "gyms", noun: "Gyms and Fitness Studios", re: /gym|fitness|pilates|yoga|training|strength|boot camp|athletic club/i, cats: ["fitness"], blurb: "gyms, strength studios, Pilates, yoga and personal training", tips: ["Most gyms offer a free trial class or day pass", "Ask about contract length and cancellation terms", "Boutique studios cap class sizes, so book popular times ahead"] },
  { slug: "nail-salons", noun: "Nail Salons", re: /nail/i, cats: ["beauty"], blurb: "manicures, pedicures, gel, dip and nail art", tips: ["Walk-ins are easier on weekday mornings", "Ask about sanitation practices and tool sterilization", "Book ahead before holidays and events"] },
  { slug: "med-spas", guide: "<h2 style=\"font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px\">Choosing a med spa in Carmel</h2><p>Carmel's spas and med spas are spread across the Arts &amp; Design District, Carmel City Center, Clay Terrace and the Meridian Street corridor. Common treatments include facials, injectables, laser treatments and body contouring. Ask who will perform your treatment, what training and licensing they have and which devices they use, and book a consultation before committing to a package.</p>", faqs: [{"q": "What treatments do Carmel med spas offer?", "a": "Common offerings include facials, injectables, laser treatments and body contouring. Menus vary, so check the spa's site or call."}, {"q": "How do I choose a safe med spa?", "a": "Ask who performs injectables and lasers and what their medical license and training are, confirm physician oversight, and start with a consultation before buying a package."}], noun: "Spas and Med Spas", re: /\bspa\b|med spa|wellness|massage|facial/i, cats: ["beauty", "fitness"], blurb: "day spas, med spas, massage, facials and recovery treatments", tips: ["Ask who performs treatments and their credentials", "Book a consultation before committing to a treatment plan", "Ask about package pricing for recurring treatments"] },
  { slug: "real-estate-agents", noun: "Real Estate Agents", re: /real estate|realty|broker/i, cats: ["realestate"], blurb: "agents and teams who know Carmel neighborhoods, schools and new construction", tips: ["Ask which Carmel neighborhoods and school boundaries the agent knows best", "New construction and luxury properties often need a specialist", "Ask for recent comparable sales before pricing or making an offer"] },
  { slug: "kids-activities", noun: "Kids Activities and Classes", re: /gymnastics|ninja|music|martial|karate|taekwondo|krav|boxing|tumbling|lessons/i, cats: ["kids", "fitness"], blurb: "gymnastics, music lessons, martial arts and after-school programs", tips: ["Ask about trial classes before committing to a season", "Check class sizes and instructor certifications", "Summer camps fill early, so register in spring"] },
  { slug: "electricians", noun: "Electricians", re: /electric/i, cats: ["home"], blurb: "electrical repairs, panel upgrades, lighting, generators and EV chargers", tips: ["Hire a qualified, insured electrical contractor for anything beyond basic fixtures", "Ask about EV charger installs and whole-home surge protection", "Get permits pulled for panel upgrades and new circuits"] },
  { slug: "roofers", noun: "Roofers", re: /roof/i, cats: ["home"], blurb: "shingle and metal roofs, repairs, replacements and storm damage", tips: ["Ask for proof of licensing and insurance before work begins", "Get photos of any damage and a written scope, especially for insurance claims", "After hail or wind storms, be wary of door-knocking out-of-town crews"] },
  { slug: "tree-service", noun: "Tree Services", re: /tree serv|stump|arborist|tree seed/i, cats: ["home"], blurb: "tree trimming, tree removal, stump grinding and storm cleanup", tips: ["Look for an ISA Certified Arborist and ask for proof of liability and workers comp insurance", "Get the scope in writing, including debris haul-away and stump grinding", "Schedule structural pruning before storm season"] },
  { slug: "pest-control", noun: "Pest Control Companies", re: /pest|exterminat|wildlife/i, cats: ["home"], blurb: "ants, termites, roaches, rodents, mosquitoes and wildlife removal", tips: ["Ask whether treatments are pet and child friendly", "Compare one-time treatments with quarterly plans", "Termite inspections are worth scheduling before buying a home"] },
  { slug: "landscaping", noun: "Landscaping and Lawn Care Companies", re: /landscap|lawn/i, cats: ["home"], blurb: "lawn care, landscape design and installation, and maintenance", tips: ["Check your HOA's landscaping rules before major changes", "Ask about irrigation checks heading into summer", "Get itemized quotes for design-and-install projects"] },
  { slug: "orthodontists", noun: "Orthodontists", re: /orthodont/i, cats: ["health"], blurb: "braces and clear aligners for kids, teens and adults", tips: ["Most orthodontists offer a free consultation, so compare two", "Ask about total treatment cost, payment plans and what retainers cost after", "Check whether your dental plan includes an orthodontic benefit"] },
  { slug: "pediatricians", noun: "Pediatricians", re: /pediatric(?!\s*dent)|pediatrics/i, cats: ["health"], blurb: "well-child visits, vaccines, sick visits and sports physicals", tips: ["Call ahead to confirm the practice is accepting new patients and takes your insurance", "Ask about same-day sick visits and after-hours phone lines", "Schedule back-to-school and sports physicals early in the summer"] },
  { slug: "urgent-care", noun: "Urgent Care Clinics", re: /urgent|hospital|medical campus/i, cats: ["health"], blurb: "walk-in care for minor injuries and illnesses, with X-ray and labs", tips: ["For emergencies, call 911 or go to the nearest emergency room", "Urgent care handles minor injuries, illnesses, stitches and X-rays", "Check in online where offered to cut your wait"] },
  { slug: "physical-therapy", noun: "Physical Therapists", re: /physical therapy|physiotherapy|rehabilitation/i, cats: ["health"], blurb: "injury rehab, post-surgical recovery and sports performance", tips: ["Ask your insurer whether it wants a referral before your first visit", "Ask how much one-on-one time you get with the therapist each visit", "Consistency matters, so pick a clinic close to home or work"] },
  { slug: "chiropractors", noun: "Chiropractors", re: /chiropract|spine/i, cats: ["health"], blurb: "spinal adjustments, back and neck pain and injury care", tips: ["Ask about the exam and imaging process before treatment starts", "Check whether your insurance covers chiropractic visits", "Be cautious of long prepaid treatment packages on day one"] },
  { slug: "counseling", noun: "Counselors and Therapists", re: /counsel|psychotherapy|therapy(?!.*physical)/i, cats: ["health"], blurb: "individual, couples and family counseling", tips: ["Ask about the therapist's licensure and areas of focus", "Check whether they take your insurance or offer superbills", "Many practices offer a brief free phone consult to check fit"] },
  { slug: "accountants", noun: "CPAs and Accountants", re: /cpa|account|tax/i, cats: ["services"], blurb: "tax preparation and planning, bookkeeping, payroll and CFO services", tips: ["Book early, since calendars fill fast before tax deadlines", "Ask whether they specialize in your situation, such as small business or equity compensation", "Confirm who actually prepares your return and how questions are handled year-round"] },
  { slug: "financial-advisors", noun: "Financial Advisors", re: /financial advisor|wealth/i, cats: ["services"], blurb: "retirement planning, investments and wealth management", tips: ["Ask whether the advisor is a fiduciary and how they are paid", "Compare fee-only, fee-based and commission models", "Check credentials like CFP and the firm's Form ADV"] },
  { slug: "law-firms", noun: "Law Firms", re: /law\b|attorney|legal/i, cats: ["services"], blurb: "family law, estate planning, probate and business matters", tips: ["Most firms offer an initial consultation, so ask what it costs", "Ask who will actually handle your case day to day", "Get the fee structure in writing, whether hourly, flat or contingency"] },
  { slug: "hair-salons", noun: "Hair Salons", re: /hair salon|blowout|salon(?! ?& ?spa suites)/i, cats: ["beauty"], blurb: "haircuts, color, highlights, extensions and blowouts", tips: ["Book color appointments a week or two ahead, especially before holidays", "Ask for a consultation before a big color change", "Check whether the salon charges by stylist level"] },
  { slug: "barbershops", noun: "Barbershops", re: /barber/i, cats: ["beauty"], blurb: "men's and kids' haircuts, fades, beard trims and hot towel shaves", tips: ["Many barbers take online bookings, which beats waiting for a walk-in chair", "Saturday mornings are the busiest time", "Bring a photo of the cut you want"] },
  { slug: "dermatologists", noun: "Dermatologists", re: /dermatolog/i, cats: ["health"], blurb: "medical, surgical and cosmetic dermatology, skin checks and acne care", tips: ["New-patient appointments can book out weeks ahead, so call early", "Confirm the practice is in network with your insurance", "Ask whether you'll see a dermatologist or a physician assistant"] },
  { slug: "eye-doctors", noun: "Eye Doctors", re: /eye doctor|optomet|ophthalm|eye care|vision/i, cats: ["health"], blurb: "eye exams, contact lens fittings, glasses and eye care", tips: ["Vision plans and medical insurance cover different things, so ask which applies", "Bring your current glasses and contact lens boxes to your exam", "Ask whether dilation is included so you can plan a ride"] },
  { slug: "primary-care", noun: "Primary Care Doctors", re: /primary care|internal medicine|family medicine|concierge/i, cats: ["health"], blurb: "family medicine, internal medicine, annual physicals and sick visits", tips: ["Ask whether the practice is accepting new patients before you book", "Check which hospital system the practice belongs to", "Many practices offer same-day sick visits if you call early"] },
  { slug: "movers", noun: "Moving Companies", re: /mover|moving/i, cats: ["home", "services"], blurb: "local and long-distance moving, packing and storage", tips: ["Get at least three in-home or video estimates", "Book four to six weeks ahead for summer and end-of-month moves", "Ask whether the quote is binding or an estimate"] },
  { slug: "house-cleaning", noun: "House Cleaning Services", re: /house cleaning|maid|cleaning service/i, cats: ["home", "services"], blurb: "recurring house cleaning, deep cleans and move-in or move-out cleaning", tips: ["Ask whether cleaners are employees or contractors, and whether they're insured and bonded", "Schedule a deep clean first, then switch to recurring service", "Clarify what's included, such as inside the oven or fridge"] },
  { slug: "painters", noun: "House Painters", re: /painter|painting/i, cats: ["home"], blurb: "interior and exterior house painting, cabinets and drywall repair", tips: ["Exterior painting is best scheduled for spring or fall", "Get a written quote that lists prep work, coats and paint brand", "Check your HOA's approved color list before picking exterior colors"] },
  { slug: "garage-door", noun: "Garage Door Companies", re: /garage door/i, cats: ["home"], blurb: "garage door repair, spring replacement, openers and new doors", tips: ["Never try to replace torsion springs yourself", "Ask for the total price, including parts and the service call", "Ask about the warranty on parts and labor"] },
  { slug: "handymen", noun: "Handyman Services", re: /handyman/i, cats: ["home"], blurb: "home repairs, small projects, carpentry and odd jobs", tips: ["Bundle small jobs into one visit to save on trip charges", "Larger electrical, plumbing or HVAC work needs a licensed trade", "Ask whether they charge hourly or by the job"] },
  { slug: "auto-body", noun: "Auto Body Shops", re: /auto body|collision/i, cats: ["services"], blurb: "collision repair, dent repair, paint and insurance claims", tips: ["Ask your insurer how choosing your own body shop works under your policy", "Ask whether the shop uses OEM or aftermarket parts", "Ask about the warranty on paint and repairs"] },
  { slug: "insurance-agents", noun: "Insurance Agents", re: /insurance/i, cats: ["services"], blurb: "auto, home, life and business insurance from local agents", tips: ["Bundling home and auto often lowers premiums, so ask for both quotes", "Independent agents can compare several carriers", "Review your coverage every year, especially after a move or a new driver"] },
  { slug: "tutoring", noun: "Tutoring Centers", re: /tutor|learning center|test prep/i, cats: ["kids", "schools"], blurb: "tutoring, test prep, math and reading help for students", tips: ["Ask for an initial assessment so lessons target real gaps", "Start SAT and ACT prep a few months before test day", "Ask how progress is reported to parents"] },
  { slug: "martial-arts", noun: "Martial Arts Schools", re: /martial|karate|taekwondo|jiu|krav|mma|kung fu|judo/i, cats: ["fitness", "kids"], blurb: "karate, taekwondo, jiu-jitsu and martial arts classes for kids and adults", tips: ["Most schools offer a free or low-cost trial class", "Ask about contract length before signing up", "Watch a class at your child's level before enrolling"] },
  { slug: "dance-studios", noun: "Dance Studios", re: /dance/i, cats: ["kids", "fitness", "arts"], blurb: "ballet, jazz, hip hop and competitive dance classes", tips: ["Ask whether the studio is recreational, competitive or both", "Recital costumes and fees are often extra, so ask up front", "Fall registration usually opens in summer"] },
  { slug: "hotels", noun: "Hotels", re: /hotel|inn\b|suites/i, cats: ["things-to-do"], blurb: "hotels in Carmel City Center and along the Meridian Street corridor", tips: ["Weekday rates near the office parks can be higher than weekends", "Ask whether parking is free or valet only", "Book early for big concert, festival and Christkindlmarkt weekends"] },
  { slug: "dog-grooming", noun: "Dog Groomers and Pet Boarding", re: /groom|boarding|pet resort|doggy|dog daycare|camp bow wow/i, cats: ["pets"], blurb: "dog grooming, boarding, daycare and self-serve dog washes", tips: ["Most groomers and boarders require proof of rabies and other vaccines", "Book holiday boarding well ahead, since it fills fast", "Ask whether a trial day is required before boarding"] },
  { slug: "senior-living", noun: "Senior Living Communities", re: /senior living|assisted living|memory care|retirement|55\+|active adult/i, cats: ["health"], blurb: "55+ active adult apartments, independent living, assisted living and memory care communities", guide: seniorGuide(), tips: ["Visit at mealtime to get a feel for daily life", "Ask what is included in the monthly fee and what costs extra", "Ask to see the community's state license and most recent inspection report", "Tour at least three communities before you decide"] },
  { slug: "wedding-venues", noun: "Wedding and Event Venues", re: /event venue|wedding/i, cats: ["services"], blurb: "wedding, reception and private event venues", tips: ["Popular spring and fall dates book a year or more ahead", "Ask whether the venue requires its own caterer or allows outside vendors", "Ask about a rain plan for outdoor ceremonies"] },
  { slug: "preschools", noun: "Preschools and Daycares", re: /preschool|montessori|goddard|kindercare|daycare|early learning/i, cats: ["schools", "kids"], blurb: "preschool, pre-K, Montessori and early learning programs", tips: ["Tour at drop-off or pickup time to see the real routine", "Ask about teacher ratios, turnover and curriculum approach", "Waitlists are common, so start looking six months or more ahead"] }
];
const SERVICE_GUIDES = JSON.parse(fs.readFileSync(path.join(SRC, "data/service-guides.json"), "utf8"));
const SVC_CATS = ["home", "health", "pets", "realestate", "fitness", "beauty", "services", "kids", "schools"];
const servicePagesBuilt = [];
for (const sp of SERVICE_PAGES) {
  const list = places.filter(p => (sp.cats || SVC_CATS).includes(p.cat) && sp.re.test(p.type + " " + p.name));
  if (list.length < 2) continue;
  servicePagesBuilt.push({ ...sp, count: list.length });
  const url = `/services/${sp.slug}/`;
  const faqs = [
    { q: `How do I find the best ${sp.noun.toLowerCase()} in Carmel, IN?`, a: `Start with providers based in or regularly serving Carmel, check licensing and reviews, and get more than one quote for bigger jobs. This page lists ${list.length} options for ${sp.blurb}.` },
    ...(sp.faqs || []), ...((SERVICE_GUIDES[sp.slug] || {}).faqs || []).map(f => ({ q: esc(f.q), a: esc(f.a) })),
    { q: `Do these ${sp.noun.toLowerCase()} serve all of Carmel?`, a: `Most serve all of Carmel, including the 46032 and 46033 ZIP codes, and many also serve nearby Fishers, Westfield and Zionsville. Call to confirm they cover your address.` }
  ];
  const intro = listIntro(`<p>Looking for the best ${sp.noun.toLowerCase()} in Carmel, Indiana? Here are ${list.length} local providers for ${sp.blurb} in and around Carmel, with addresses and phone numbers where available.</p>${sp.guide || ""}${SERVICE_GUIDES[sp.slug] && SERVICE_GUIDES[sp.slug].paras ? `<h2 style="font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px">${esc(SERVICE_GUIDES[sp.slug].heading)}</h2>${SERVICE_GUIDES[sp.slug].paras.map(t => `<p>${esc(t)}</p>`).join("")}` : ""}<h2 style="font-family:var(--serif);font-weight:500;font-size:24px;margin:22px 0 8px">Tips for hiring ${sp.noun.toLowerCase()} in Carmel</h2><ul>${sp.tips.map(t => `<li>${t}</li>`).join("")}</ul><p>Own one of these businesses? <a href="/add-your-business/">Claim or add your listing</a> for free.</p>`)
    + `<div class="prose prose-narrow" style="margin:28px 0"><h2 style="font-family:var(--serif);font-weight:500;font-size:24px">Frequently asked questions</h2>${faqs.map(f => `<h3 style="font-size:17px;margin:16px 0 4px">${f.q}</h3><p>${f.a}</p>`).join("")}</div>`;
  directoryPage({
    urlPath: url, crumbs: [["Home", "/"], ["Local services", "/services/"], [sp.noun, url]],
    h1: `Best ${sp.noun} in Carmel, IN`, sub: `Local ${sp.noun.toLowerCase()} serving Carmel and Hamilton County: ${sp.blurb}.`,
    title: `Best ${sp.noun} in Carmel, IN (${new Date(BUILD_DATE).getFullYear()} Guide)`,
    description: `Find the best ${sp.noun.toLowerCase()} in Carmel, Indiana: ${list.length} local options for ${sp.blurb}, with addresses, phone numbers and hiring tips.`,
    list, showFilters: false, intro
  });
}
const serviceLinks = `<div class="prose prose-narrow" style="margin-bottom:24px"><h2 style="font-family:var(--serif);font-weight:500;font-size:24px">Browse by service</h2><p>${SERVICE_PAGES.filter(sp => places.filter(p => (sp.cats || SVC_CATS).includes(p.cat) && sp.re.test(p.type + " " + p.name)).length >= 2).map(sp => `<a href="/services/${sp.slug}/">${sp.noun}</a>`).join(" &middot; ")}</p></div>`;
directoryPage({
  heroImg: photo("city-center-drive"), urlPath: "/services/", crumbs: [["Home", "/"], ["Local services", "/services/"]],
  h1: "Local services in Carmel, IN", sub: "HVAC and plumbing, dentists, veterinarians, gyms, spas and real estate, serving Carmel and Hamilton County.",
  title: "Carmel, IN Local Services: HVAC, Plumbers, Dentists, Vets, Gyms and More",
  description: "Find local services in Carmel, Indiana: HVAC and AC repair, plumbers, dentists, veterinarians, gyms, spas, kids classes and real estate teams.",
  list: places.filter(p => ["home", "health", "pets", "realestate", "fitness", "beauty", "kids", "services", "schools"].includes(p.cat)),
  intro: listIntro(`<p>From a furnace repair in the middle of January to a vet on a Saturday morning, these are local providers in and around Carmel. Listings include the business address and phone where available. Own an Carmel business? <a href="/add-your-business/">Add it free</a>, and providers can claim their listing to add hours, photos and services.</p>`) + serviceLinks
});

// ---------- Place pages ----------
const AREA_TEXT = {
  "Arts & Design District": "in the Arts & Design District area, around Main Street and Range Line Road in Old Town Carmel",
  "Carmel City Center": "in the Carmel City Center area, the central part of town around Range Line Road, City Center Drive and Carmel Drive",
  "Midtown Carmel": "in Midtown Carmel, the stretch along Monon Boulevard between the Arts & Design District and Carmel City Center",
  "Clay Terrace": "at Clay Terrace, the open-air shopping and dining center on Carmel's north side",
  "Old Meridian": "in the Old Meridian Street area of Carmel",
  "Meridian Corridor": "along the Meridian Street (U.S. 31) corridor, Carmel's main office and medical district",
  "Home Place": "in the Home Place area on Carmel's south side",
  "East Carmel": "on the east side of Carmel",
  "West Carmel": "on the west side of Carmel",
  "Village of WestClay": "in the Village of WestClay, the planned neighborhood with its own village center on Carmel's west side"
};
// Links from listings to the Arts & Design District and Carmel City Center guides.
const districtOf = (p) => AREA_DISTRICT[p.area] || "";
const districtLinks = (p) => {
  const k = districtOf(p); if (!k || !DISTRICTS_LITE[k]) return "";
  const d = DISTRICTS_LITE[k];
  const pick = p.cat === "restaurants" ? ["restaurants", "parking"] : p.cat === "shopping" ? ["shopping", "parking"] : ["things-to-do", "parking"];
  return `<p><strong>Planning a visit?</strong> See our <a href="/${k}/">complete ${esc(d)} guide</a>, including ${pick.map(s => `<a href="/${k}/${s}/">${s === "parking" ? "parking and hours" : s.replace(/-/g, " ")}</a>`).join(" and ")}.</p>`;
};
const DISTRICTS_LITE = { "arts-and-design-district": "Arts & Design District", "carmel-city-center": "Carmel City Center" };
const AREA_GUIDE = {
  "Arts & Design District": "The Arts & Design District is built for walking. Brick sidewalks, life-size sculptures by J. Seward Johnson, galleries, design showrooms, shops and restaurants line Main Street and Range Line Road, and the Monon Greenway crosses Main Street in the middle of it. Public parking includes the Carmel Lions Club lot on East Main Street, the Sophia Square garage (enter from 1st Avenue NW), the Indiana Design Center garage on South Range Line Road and on-street spaces, so most people park once and walk.",
  "Carmel City Center": "Carmel City Center sits at the southwest corner of Range Line Road and City Center Drive, with shops and restaurants at street level and the Center for the Performing Arts, home of the Palladium concert hall, next door. Free parking is available on the street, on the plaza level, in the underground garage and in the Veterans Way garage. Carter Green, the lawn beside the Palladium, hosts the <a href=\"/places/carmel-farmers-market/\">Carmel Farmers Market</a>, the <a href=\"/places/carmel-christkindlmarkt/\">Carmel Christkindlmarkt</a> and <a href=\"/places/the-ice-at-carter-green/\">The Ice at Carter Green</a>.",
  "Midtown Carmel": "Midtown fills the blocks between the Arts & Design District and Carmel City Center along Monon Boulevard, a wide walking and biking stretch of the Monon Greenway with places to sit, eat and meet friends around Midtown Plaza. It is an easy walk north to Main Street or south to City Center.",
  "Clay Terrace": "Clay Terrace is an open-air center on Carmel's north side with shops, restaurants and services along Clay Terrace Boulevard. Stores have parking close to the door, and restaurants keep their own hours.",
  "Meridian Corridor": "The Meridian Street corridor follows U.S. 31 through the middle of Carmel. It is the city's main office and medical district, home to IU Health North Hospital and Ascension St. Vincent Carmel, along with hotels, restaurants and shopping centers. Most stops have their own parking lots."
};
const CAT_TIPS = {
  restaurants: ["Hours and menus change, so check the restaurant's website or call ahead before you go", "Weekend evenings on Main Street and at City Center are the busiest times, so book ahead", "Many Carmel restaurants offer takeout and delivery through their own sites"],
  home: ["Ask whether the company is insured, and licensed where a license is required, before work begins", "Get a written estimate, and compare at least two quotes for bigger jobs", "Ask about maintenance plans, which can lower costs over time"],
  health: ["Call ahead to confirm they accept your insurance", "Ask about new patient availability and wait times", "For emergencies, call 911 or go to the nearest emergency room"],
  pets: ["Call ahead to confirm new patient availability", "Bring your pet's vaccination and medical records to the first visit", "Ask about after-hours and emergency options"],
  realestate: ["Ask which Carmel neighborhoods and school boundaries the agent knows best", "New construction and luxury properties often need a specialist", "Ask for recent comparable sales before pricing or making an offer"]
};
const ENRICH = fs.existsSync(path.join(SRC, "data/enrich.json")) ? Object.fromEntries(Object.entries(json("data/enrich.json")).filter(([, e]) => !e.live || e.live <= BUILD_DATE)) : {};
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };
for (const p of places) {
  const listUrl = p.cat === "restaurants" ? "/restaurants/" : `/directory/?cat=${p.cat}`;
  const crumbs = [["Home", "/"], [catLabel(p.cat), listUrl], [p.name, `/places/${p.slug}/`]];
  const sameType = places.filter(x => x.slug !== p.slug && x.cat === p.cat && (p.cuisine ? x.cuisine === p.cuisine : x.type === p.type)).slice(0, 4);
  const nearby = places.filter(x => x.slug !== p.slug && p.area && x.area === p.area && !sameType.includes(x)).slice(0, 4);
  const more = sameType.length + nearby.length < 4 ? places.filter(x => x.slug !== p.slug && x.cat === p.cat && !sameType.includes(x) && !nearby.includes(x)).slice(0, 4 - sameType.length - nearby.length) : [];
  const street = p.address && /^\d/.test(p.address) ? p.address : "";
  const addrParts = street.match(/^(.*),\s*([^,]+),\s*IN\s*(\d{5})$/);
  const isNearby = (p.area || "").includes("nearby");
  const city = isNearby && p.address ? p.address.split(",").slice(-2, -1)[0].trim() : "Carmel";
  const areaText = AREA_TEXT[p.area] || (isNearby ? `a short drive from Carmel in ${city}` : "in Carmel, Indiana");
  const kind = p.cat === "restaurants" ? (p.cuisine ? p.cuisine.toLowerCase() + " " : "") + (/(bar|tavern|saloon|lounge)/i.test(p.type) ? "spot" : "restaurant") : p.type.toLowerCase();
  const tips = (p.tips && p.tips.length ? p.tips : CAT_TIPS[p.cat] || []);
  const E = ENRICH[p.slug];
  const faq = E && E.faq ? E.faq.map(([q, a]) => ({ q, a })) : [
    { q: `Where is ${p.name} located?`, a: p.serviceArea ? `${p.name} comes to you. It serves ${p.serviceArea}, and has no public walk-in location.` : p.address ? `${p.name} is located at ${p.address}, ${areaText}.` : `${p.name} is ${areaText}. Use the directions button for the exact location.` },
    ...(p.cat === "restaurants" ? [{ q: `What kind of food does ${p.name} serve?`, a: `${p.name} is a ${p.type.toLowerCase()} spot in ${city}. ${p.desc}` }] : [{ q: `What does ${p.name} offer?`, a: `${p.name} is listed under ${catLabel(p.cat).toLowerCase()} (${p.type.toLowerCase()}). ${p.desc}` }]),
    { q: `What are ${p.name}'s hours?`, a: p.hours ? `${p.name} hours: ${p.hours}. Hours can change on holidays, so ${p.phone ? "call " + p.phone : "check ahead"} to confirm.` : p.website ? `Hours can change seasonally, so check ${hostOf(p.website)} or call ahead before visiting.` : `Hours can change seasonally, so call ahead or check the business's official listing before visiting.` },
    ...(p.phone ? [{ q: `What is the phone number for ${p.name}?`, a: `You can reach ${p.name} at ${p.phone}.` }] : []),
    ...((() => { const s = dayHours(p.hours, "Sun"); if (!s || /\b(open|now)\b/i.test(p.name)) return []; return [{ q: `Is ${p.name} open on Sunday?`, a: s === "closed" ? `No. ${p.name} is closed on Sundays.` : `Yes. ${p.name} is open on Sundays, ${s}.` }]; })()),
    ...(p.extraFaq || [])
  ];
  const ldPlace = {
    "@context": "https://schema.org", "@type": p.schema || "LocalBusiness", name: p.name, description: p.about && p.about.length ? p.about.join(" ") : p.desc, url: `${SITE}/places/${p.slug}/`,
    ...(addrParts ? { address: { "@type": "PostalAddress", streetAddress: addrParts[1], addressLocality: addrParts[2], addressRegion: "IN", postalCode: addrParts[3], addressCountry: "US" } } : { address: { "@type": "PostalAddress", addressLocality: isNearby ? city : "Carmel", addressRegion: "IN", addressCountry: "US" } }),
    ...(p.serviceArea ? { areaServed: p.serviceArea } : {}), ...(p.phone ? { telephone: p.phone } : {}), ...(p.openingHours ? { openingHours: p.openingHours } : {}), ...(p.priceRange ? { priceRange: p.priceRange } : {}), ...(p.cuisine ? { servesCuisine: p.cuisine } : {}), ...(p.website ? { sameAs: [p.website] } : {})
  };
  const ldFaq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) };
  const telHref = p.phone ? "tel:+1" + p.phone.replace(/\D/g, "").replace(/^1/, "") : "";
  const actions = `<div class="pl-actions">${p.serviceArea ? "" : `<a class="btn btn-primary" href="${mapsLink(p)}" rel="noopener" target="_blank">Get directions</a>`}${p.phone ? `<a class="btn btn-ghost" href="${telHref}">Call ${esc(p.phone)}</a>` : ""}${p.website ? `<a class="btn btn-ghost" href="${esc(p.website)}" rel="noopener ${p.premium ? "sponsored" : "nofollow"}" target="_blank">Visit website</a>` : ""}${p.premium && p.booking ? `<a class="btn btn-primary" href="${esc(p.booking)}" rel="noopener sponsored" target="_blank">Book now</a>` : ""}</div>`;
  const facts = `<dl class="pl-facts">
      <div><dt>Category</dt><dd><a href="${listUrl}">${esc(catLabel(p.cat))}</a></dd></div>
      <div><dt>Type</dt><dd>${esc(p.type)}</dd></div>
      <div><dt>${p.serviceArea ? "Service area" : p.address ? "Address" : "Area"}</dt><dd>${esc(p.serviceArea || p.address || p.area || "Carmel, IN")}</dd></div>
      ${p.hours ? `<div><dt>Hours</dt><dd>${esc(p.hours)}</dd></div>` : ""}
      ${p.phone ? `<div><dt>Phone</dt><dd><a href="${telHref}">${esc(p.phone)}</a></dd></div>` : ""}
      ${p.website ? `<div><dt>Website</dt><dd><a href="${esc(p.website)}" rel="noopener nofollow" target="_blank">${esc(hostOf(p.website))}</a></dd></div>` : ""}
      ${p.checked ? `<div><dt>Details checked</dt><dd>${new Date(p.checked + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}</dd></div>` : ""}
    </dl>`;
  const miniList = (title, list) => list.length ? `<section class="pl-section"><h2>${title}</h2><ul class="pl-mini">${list.map(x => `<li><a href="/places/${x.slug}/"><strong>${esc(x.name)}</strong><span>${esc(x.type)}${x.area ? " &middot; " + esc(x.area) : ""}</span></a></li>`).join("")}</ul></section>` : "";
  const extras = [p.hours ? "Hours" : "", p.phone ? "Phone" : "", p.cat === "restaurants" ? "Menu" : "", street ? "Address" : ""].filter(Boolean).slice(0, 3);
  const nameHasCity = new RegExp(city, "i").test(p.name);
  const lead = nameHasCity ? `${p.name} in ${city}, IN` : `${p.name} ${city}, IN`;
  const title = p.title || ((p.hours || p.phone) && p.cat !== "coming-soon" ? `${lead}: ${extras.join(", ").replace(/, ([^,]*)$/, " & $1")}` : `${p.name}, ${city} IN: ${p.type}${p.cat === "restaurants" && street ? ", " + street.split(",")[0] : ""}`);
  const body = `
<section class="pl-head${p.premium ? " is-featured" : ""}${listingImg(p) ? " has-img" : ""}">${listingImg(p) ? `<div class="ph-bg" style="background-image:url(${listingImg(p)})" aria-hidden="true"></div>` : ""}<div class="wrap">
  ${crumbsHTML(crumbs)}
  <div class="pl-title">${p.premium && p.logo ? `<img class="pl-logo" src="${p.logo}" alt="${esc(p.name)} logo" width="88" height="88">` : ""}<div><span class="pill ver" style="background:rgba(255,255,255,.14);color:#fff">${esc(catLabel(p.cat))}</span>${p.premium ? ' <span class="pill feat">Featured</span>' : ""}<h1>${esc(p.name)}</h1><p>${esc(p.type)}${p.area ? " &middot; " + areaLink(p.area) : ""}</p></div></div>
  ${actions}
</div></section>
${p.premium ? `<div class="wrap"><div class="feat-cust"><span class="feat-star" aria-hidden="true">&#9733;</span><div><strong>Featured customer</strong><span>${esc(p.name)} is a Featured partner of Carmel List, a local business we're proud to support.</span></div></div></div>` : ""}
<div class="wrap">${sponsor()}</div>
<div class="wrap pl-grid">
  <article class="pl-main">
    ${E ? enrichArticle(p, E, { esc, places, weekHours, toMin, DAY_FULL, siteName: "Carmel List", tz: "America/Indiana/Indianapolis", posts: postsByPlace[p.slug] || [], areaHTML: `<p>${areaUrl(p.area) ? `See everything we list <a href="${areaUrl(p.area)}">in ${/Corridor|Bridge$|Parkway$/.test(areaName(p.area)) ? "the " : ""}${esc(areaName(p.area))}${/Bridge$/.test(areaName(p.area)) ? " area" : ""}</a>, or browse` : "Browse"} all <a href="${listUrl}">${esc(catLabel(p.cat).toLowerCase())}</a> in the directory.</p>${districtLinks(p)}` }) : `    ${p.take ? (() => { const out = []; const rows = weekHours(p.hours); if (rows) { const fx = hoursFacts(rows); out.push(fx.closed.length ? `Closed ${dayList(fx.closed)}` : "Open seven days a week"); if (fx.late.length) out.push(`Open late (9:30pm or later) on ${dayList(fx.late)}`); if (fx.early.length) out.push(`Opens early on ${dayList(fx.early)}`); } if (p.priceRange) out.push(`Price range: ${esc(p.priceRange)}`); if (p.area) out.push(`Located in ${esc(areaName(p.area))}`); const peers = places.filter(x => x.cat === p.cat && x.slug !== p.slug && (p.cuisine ? x.cuisine === p.cuisine : x.type === p.type)).length; if (peers) out.push(p.cuisine && p.cat === "restaurants" ? `One of ${peers + 1} ${esc(p.cuisine)} spots in our restaurant guide` : `One of ${peers + 1} ${esc(p.type.toLowerCase())} listings in our directory`); return `<section class="pl-section pl-take"><h2>Our take on ${esc(p.name)}</h2><p>${esc(p.take)}</p>${p.bestFor && p.bestFor.length ? `<p class="pl-best"><strong>Best for:</strong> ${p.bestFor.map(b => `<span class="best-chip">${esc(b)}</span>`).join("")}</p>` : ""}${out.length ? `<h3>Key takeaways</h3><ul class="tips">${out.map(t => `<li>${t}</li>`).join("")}</ul>` : ""}<p class="pl-take-note">${p.premium ? "Featured placement is paid; our take is still the Carmel List team's own opinion." : "Our take is the Carmel List team's independent opinion, based on public information. Businesses don't pay for it."}</p></section>`; })() : ""}
    <section class="pl-section"><h2>About ${esc(p.name)}</h2>
      ${p.status ? `<p class="pl-lede" style="border-left:4px solid #8352CF;padding-left:12px"><strong>Status:</strong> ${esc(p.status)}</p>` : ""}
      ${p.about && p.about.length ? p.about.map((t, i) => `<p${i === 0 ? ' class="pl-lede"' : ""}>${esc(t)}</p>`).join("") : `<p class="pl-lede">${esc(p.desc)}</p>`}
      <p>${esc(p.name)} is ${areaText}. ${p.cat === "restaurants" ? `It is one of ${places.filter(x => x.cat === "restaurants").length} places to eat and drink in our <a href="/restaurants/">Carmel restaurant guide</a>${p.cuisine ? `, and part of the city's ${esc(p.cuisine)} dining scene` : ""}.` : `Browse more ${esc(catLabel(p.cat).toLowerCase())} in our <a href="${listUrl}">Carmel directory</a>.`}</p>
      ${p.link ? `<p><a href="${p.link}">Read our full guide</a></p>` : ""}
    </section>
    ${p.premium && p.deals ? `<section class="pl-section pl-deal"><h2>Current special</h2><p>${esc(p.deals)}</p>${p.booking ? `<a class="btn btn-primary" href="${esc(p.booking)}" rel="noopener sponsored" target="_blank">Book now</a>` : ""}</section>` : ""}
    ${p.premium && p.photos && p.photos.length ? `<section class="pl-section"><h2>Photos of ${esc(p.name)}</h2><div class="pl-gallery">${p.photos.map((u, i) => `<a href="${u}" target="_blank" rel="noopener"><img src="${u}" alt="${esc(p.name)} photo ${i + 1}" loading="lazy"></a>`).join("")}</div></section>` : ""}
    ${p.premium && (p.facebook || p.instagram) ? `<section class="pl-section"><h2>Follow ${esc(p.name)}</h2><p class="pl-social">${p.facebook ? `<a href="${esc(p.facebook)}" rel="noopener sponsored" target="_blank">Facebook</a>` : ""}${p.instagram ? `<a href="${esc(p.instagram)}" rel="noopener sponsored" target="_blank">Instagram</a>` : ""}</p></section>` : ""}
    ${(() => { const rows = weekHours(p.hours); if (!rows) return ""; const fx = hoursFacts(rows); const notes = [fx.closed.length ? `Closed ${dayList(fx.closed)}.` : `Open seven days a week.`, fx.early.length ? `Opens early (7:30am or before) on ${dayList(fx.early)}.` : "", fx.late.length ? `Open late (9:30pm or later) on ${dayList(fx.late)}.` : ""].filter(Boolean).join(" "); return `<section class="pl-section"><h2>${esc(p.name)} hours by day</h2><table class="hours-table"><tbody>${rows.map(([d, v]) => `<tr><th scope="row">${DAY_FULL[d]}</th><td>${v ? (v === "closed" ? "Closed" : esc(v)) : "Not listed"}</td></tr>`).join("")}</tbody></table><p>${notes} Holiday hours can differ${p.phone ? `, so call ${esc(p.phone)} before a holiday visit` : ""}.${p.checked ? ` Hours last checked ${new Date(p.checked + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })}.` : ""}</p></section>`; })()}
    ${(() => { const pool = places.filter(x => x.slug !== p.slug && x.cat === p.cat && x.cat !== "coming-soon" && (p.cuisine ? x.cuisine === p.cuisine : x.type === p.type)); const fill = pool.length < 4 ? places.filter(x => x.slug !== p.slug && x.cat === p.cat && !pool.includes(x) && x.area === p.area) : []; const list = pool.concat(fill).filter(x => x.hours || x.phone).slice(0, 6); if (list.length < 2) return ""; const sun = (x) => { const v = dayHours(x.hours, "Sun"); return v ? (v === "closed" ? "Closed" : esc(v)) : "&ndash;"; }; return `<section class="pl-section"><h2>Compare ${esc(p.name)} with similar ${p.cat === "restaurants" ? "restaurants" : "places"}</h2><div class="table-wrap"><table class="compare-table"><thead><tr><th>Name</th><th>Area</th><th>Sunday</th><th>Phone</th></tr></thead><tbody><tr class="is-current"><td><strong>${esc(p.name)}</strong></td><td>${esc((p.area || "Carmel").replace(" (nearby)", ""))}</td><td>${sun(p)}</td><td>${p.phone ? esc(p.phone) : "&ndash;"}</td></tr>${list.map(x => `<tr><td><a href="/places/${x.slug}/">${esc(x.name)}</a></td><td>${esc((x.area || "Carmel").replace(" (nearby)", ""))}</td><td>${sun(x)}</td><td>${x.phone ? esc(x.phone) : "&ndash;"}</td></tr>`).join("")}</tbody></table></div></section>`; })()}
    ${AREA_GUIDE[p.area] ? `<section class="pl-section"><h2>Visiting ${p.area === "Meridian Corridor" ? "the Meridian Corridor" : p.area === "Arts & Design District" ? "the Arts &amp; Design District" : esc(p.area.replace(" (nearby)", ""))}</h2><p>${AREA_GUIDE[p.area]}</p>${districtLinks(p)}</section>` : districtLinks(p) ? `<section class="pl-section">${districtLinks(p)}</section>` : ""}
    ${(postsByPlace[p.slug] || []).length ? `<section class="pl-section"><h2>Featured in our Carmel guides</h2><ul class="tips">${postsByPlace[p.slug].slice(0, 6).map(x => `<li><a href="/blog/${x.slug}/">${esc(x.h1)}</a></li>`).join("")}</ul></section>` : ""}
    ${tips.length ? `<section class="pl-section"><h2>Good to know</h2><ul class="tips">${tips.map(t => `<li>${esc(t)}</li>`).join("")}</ul></section>` : ""}
    <section class="pl-section"><h2>Frequently asked questions</h2><div class="faq" style="margin-top:0">${faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("")}</div></section>
    ${miniList(p.cuisine ? `More ${esc(p.cuisine)} spots in Carmel` : `Similar ${esc(catLabel(p.cat).toLowerCase())}`, sameType.concat(more))}
    ${miniList(`Also ${p.area && !isNearby ? "in " + esc(areaName(p.area)) : "nearby"}`, nearby)}`}
    <div class="claim">Own or manage ${esc(p.name)}? <a href="/add-your-business/?claim=${p.slug}">Claim this listing</a> to add photos, hours and your menu or services, or <a href="/add-your-business/?claim=${p.slug}">suggest an edit</a>.</div>
  </article>
  <aside><div class="sticky-rail">
    <div class="pl-card">
      <h2>At a glance</h2>
      ${facts}
      <a class="btn btn-primary" style="width:100%" href="${mapsLink(p)}" rel="noopener" target="_blank">Get directions</a>
    </div>
  </div></aside>
</div>
<div class="wrap">${sponsor()}</div>${newsletter}`;
  const firstSentence = p.desc.split(/(?<=[a-z]{3}\.)\s/)[0];
  const cut = (t, n) => t.length <= n ? t : t.slice(0, n - 3).replace(/[\s,;:]+\S*$/, "") + "...";
  let tail = [street ? `${street.split(",")[0]}, ${city}.` : "", p.phone ? `Call ${p.phone}.` : ""].filter(Boolean).join(" ");
  if (p.hours && (tail + p.hours).length < 75) tail = `${tail} Hours: ${p.hours.replace(/\.$/, "")}.`.trim();
  const budget = Math.max(80, 158 - tail.length - 1);
  let desc = cut(firstSentence, budget);
  if ((desc + " " + tail).length <= 160) desc = (desc + " " + tail).trim();
  if (p.meta) desc = p.meta;
  add(`/places/${p.slug}/`, layout({ title, description: desc, urlPath: `/places/${p.slug}/`, body, jsonld: [crumbsLD(crumbs), ldPlace, ldFaq] }), "0.6", [p.checked, p.live, E && E.live].filter(Boolean).sort().pop() || BUILD_DATE);
}

// ---------- Events ----------
{
  const crumbs = [["Home", "/"], ["Events", "/events/"]];
  const evLD = events.map(e => ({ "@context": "https://schema.org", "@type": "Event", name: e.title, startDate: e.start, endDate: e.end || e.start, eventStatus: "https://schema.org/EventScheduled", eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode", description: e.desc,
    location: { "@type": "Place", name: e.venue, address: e.address || "Carmel, IN" }, ...(e.url ? { url: e.url } : {}),
    image: [e.image ? SITE + e.image : SITE + "/assets/og.jpg"],
    organizer: { "@type": "Organization", name: e.organizer || e.venue, url: e.organizerUrl || e.url || SITE + "/events/" },
    performer: { "@type": "PerformingGroup", name: e.performer || e.title },
    offers: { "@type": "Offer", url: e.url || SITE + "/events/#" + e.slug, availability: "https://schema.org/InStock", validFrom: e.start, ...(e.price !== undefined ? { price: String(e.price), priceCurrency: "USD" } : {}) } }));
  const body = pageHead(crumbs, "Events in Carmel, IN", "Festivals, concerts, markets and community events happening in and around Carmel.") + `<div class="wrap">${sponsor()}</div>
<div class="wrap body-grid"><div>
  ${events.length ? "" : `<div class="empty-state"><h2>The Carmel events calendar is just getting started</h2><p>We are building this calendar now. If you are hosting a festival, concert, market, fundraiser, class or grand opening in or near Carmel, send it in and we will list it for free.</p><div class="empty-links"><a class="btn btn-primary" href="/submit-event/">Submit an event</a><a class="btn btn-ghost" href="/things-to-do/">Things to do in Carmel</a><a class="btn btn-ghost" href="/places/allied-solutions-center-for-the-performing-arts/">Center for the Performing Arts</a></div></div>`}
  <ul class="event-list">${events.map(e => `<li class="event-item" id="${e.slug}">${e.image ? `<div class="ev-img"><img src="${e.image}" alt="${esc(e.title)}" loading="lazy" width="320" height="180"><div class="date">${dateChip(e, true)}</div></div>` : `<div class="date">${dateChip(e, true)}</div>`}
    <div><h3>${esc(e.title)}</h3><div class="when">${evWhen(e)}${e.time ? " &middot; " + esc(e.time) : ""}</div>
    ${e.estimated ? `<p class="ev-est">Estimated date: ${esc(e.estimated)}.</p>` : ""}<p>${esc(e.desc)}</p><p><strong>${e.venueSlug ? `<a href="/places/${e.venueSlug}/">${esc(e.venue)}</a>` : esc(e.venue)}</strong>${e.address ? ", " + esc(e.address) : ""}</p>${e.priceText ? `<p class="ev-price">${esc(e.priceText)}</p>` : ""}${e.url ? `<p><a href="${esc(e.url)}" rel="noopener" target="_blank">Event details</a></p>` : ""}</div></li>`).join("")}</ul>
  <div class="claim" style="margin-top:32px">Hosting something in Carmel? <a href="/submit-event/">Submit your event</a> and we will add it to the calendar for free.</div>
</div><aside><div class="sticky-rail">${sponsor("rect")}</div></aside></div>
<div class="wrap">${sponsor()}</div>${newsletter}`;
  add("/events/", layout({ title: "Carmel, IN Events Calendar: Festivals, Markets and Concerts", description: "Upcoming events in Carmel, Indiana: festivals, markets, concerts and community events in the Arts & Design District, Carmel City Center and around town.", urlPath: "/events/", body, jsonld: [crumbsLD(crumbs), ...evLD] }), "0.9");
}

// ---------- Blog ----------
{
  const crumbs = [["Home", "/"], ["News", "/blog/"]];
  const body = pageHead(crumbs, "Carmel news and guides", "New openings, local guides, events and everything happening in Carmel, Indiana.") + `<div class="wrap">${sponsor()}</div>
<section class="wrap" style="padding:20px 0 48px">${posts.length ? `<div class="post-grid">${posts.map(postCard).join("")}</div>` : EMPTY_GUIDES}</section>
<div class="wrap">${sponsor()}</div>${newsletter}`;
  add("/blog/", layout({ title: "Carmel, IN News and Local Guides | Carmel List", description: "Local news and guides for Carmel, Indiana: new restaurants, Arts & Design District and City Center updates, things to do, events and more.", urlPath: "/blog/", body, jsonld: [crumbsLD(crumbs)] }), "0.9");

  for (const p of posts) {
    const urlPath = `/blog/${p.slug}/`;
    const crumbsP = [["Home", "/"], ["News", "/blog/"], [p.h1, urlPath]];
    const content = read(`content/blog/${p.slug}.html`);
    const toc = [...content.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)];
    const others = relatedPosts(p, 6);
    const body = pageHead(crumbsP, esc(p.h1), "", `<div class="article-meta"><span>By Ben Siegel</span><span>Published <time datetime="${p.published}">${fmtDate(p.published)}</time></span>${p.updated !== p.published ? `<span>Updated <time datetime="${p.updated}">${fmtDate(p.updated)}</time></span>` : ""}<span>${p.readMins} min read</span></div>`, coverFile(p)) + `<div class="wrap">${sponsor()}</div>
<div class="wrap body-grid">
  <article class="prose">
    ${coverFile(p) ? `<figure class="cover">${coverImg(p, true)}</figure>` : ""}
    ${content}
    <section class="faq" id="faq"><h2>Frequently asked questions</h2>${p.faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("")}</section>
    <section class="sources"><h2 style="font-size:20px">Sources</h2><ul>${p.sources.map(s => `<li><a href="${esc(s.url)}" rel="noopener" target="_blank">${esc(s.name)}</a></li>`).join("")}</ul>
    <p>Details on developments and schools can change. We update this guide as new information is announced. Spot something out of date? <a href="/submit-event/">Send us a tip</a>.</p></section>
    <div class="author-box"><span class="logo-tile"><svg width="36" height="36" viewBox="0 0 64 64"><use href="#logo"/></svg></span><span>Written by Ben Siegel for Carmel List, an independent local guide covering Carmel, Indiana.</span></div>
    ${others.length ? `<div class="related"><h2>Keep reading</h2><div class="post-grid">${others.map(postCard).join("")}</div></div>` : ""}
  </article>
  <aside><div class="sticky-rail">
    ${toc.length ? `<nav class="toc" aria-label="In this article"><h2>In this article</h2><ol>${toc.map(m => `<li><a href="#${m[1]}">${m[2]}</a></li>`).join("")}<li><a href="#faq">FAQ</a></li></ol></nav>` : ""}
    <div style="margin-top:24px">${sponsor("rect")}</div>
  </div></aside>
</div>
<div class="wrap">${sponsor()}</div>${newsletter}`;
    const ld = [crumbsLD(crumbsP),
      { "@context": "https://schema.org", "@type": "NewsArticle", headline: p.title.slice(0, 110), description: p.description, datePublished: p.published, dateModified: p.updated, mainEntityOfPage: SITE + urlPath, image: [SITE + (coverFile(p) || "/assets/og.jpg")],
        author: { "@type": "Person", name: "Ben Siegel", url: SITE + "/about/" }, publisher: { "@id": SITE + "/#org" }, about: { "@type": "Place", name: "Carmel, Indiana" } },
      { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: p.faq.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) }];
    add(urlPath, layout({ title: p.seoTitle, description: p.description, urlPath, body, jsonld: ld, ogType: "article", article: p, image: coverFile(p) }), "0.8", p.updated);
  }
}

// ---------- Area pages ----------
{
  const names = Object.keys(AREA_COUNTS).filter(n => AREA_COUNTS[n] >= 3).sort((a, b) => AREA_COUNTS[b] - AREA_COUNTS[a]);
  const theArea = (n) => /district|corridor|village/i.test(n) ? "the " + n : n;
  for (const n of names) {
    const list = places.filter(p => areaName(p.area) === n);
    const isNear = list.some(p => /nearby/i.test(p.area || ""));
    const key = Object.keys(AREA_GUIDE).find(k => areaName(k) === n) || Object.keys(AREA_TEXT).find(k => areaName(k) === n);
    const cats = [...new Set(list.map(p => catLabel(p.cat).toLowerCase()))].slice(0, 5);
    const guide = AREA_DISTRICT[n];
    const intro = listIntro(`<p>${list.length} places ${AREA_TEXT[key] ? esc(AREA_TEXT[key]) : isNear ? "in " + esc(n) + ", a short drive from Carmel" : "in " + esc(n)}, including ${cats.join(", ").replace(/, ([^,]*)$/, " and $1")}. Listings show an address and, where available, hours and a phone number.</p>${AREA_GUIDE[key] ? `<p>${AREA_GUIDE[key]}</p>` : ""}${guide ? `<p><strong>Planning a visit?</strong> Read our <a href="/${guide}/">complete ${esc(n)} guide</a> for where to eat, shop and park.</p>` : ""}<p>Other parts of town: ${names.filter(x => x !== n).slice(0, 12).map(x => `<a href="/areas/${slugify(x)}/">${esc(x)}</a>`).join(" &middot; ")}.</p>`);
    directoryPage({ heroImg: areaImg(n), urlPath: `/areas/${slugify(n)}/`, crumbs: [["Home", "/"], ["Areas", "/areas/"], [n, `/areas/${slugify(n)}/`]],
      h1: isNear ? `${n}, near Carmel: restaurants, shops and things to do` : `${n}, Carmel: restaurants, shops and services`, sub: `Everything we list in ${theArea(n)}, with hours and phone numbers where available.`,
      title: isNear ? `${n}, IN near Carmel: ${list.length} Places to Eat, Shop and Visit (${new Date(BUILD_DATE).getFullYear()})` : `${n} Carmel, IN: ${list.length} Restaurants, Shops & Services (${new Date(BUILD_DATE).getFullYear()})`,
      description: isNear ? `${list.length} places in ${n}, IN, a short drive from Carmel: restaurants and things to do, with addresses, hours and phone numbers.` : `${list.length} places in ${theArea(n)} in Carmel, IN: restaurants, shops, services and things to do, with addresses, hours and phone numbers.`,
      list, intro });
  }
  const crumbs = [["Home", "/"], ["Areas", "/areas/"]];
  const all = names.map(n => [n, `/areas/${slugify(n)}/`, AREA_COUNTS[n]]);
  const guides = Object.entries(AREA_DISTRICT).map(([n, k]) => `<a href="/${k}/">${esc(n)} guide</a>`).join(" &middot; ");
  const body = pageHead(crumbs, "Carmel by area", "Browse restaurants, shops and services by district, corridor and part of town.") + `<section class="wrap" style="padding:36px 0 50px"><div class="area-tiles">${all.map(([n, u, c], i) => `<a class="area-tile" href="${u}"><img src="${areaImg(n, true) || gradImg(i)}" alt="" loading="lazy" width="800" height="450"><div><strong>${esc(n)}</strong><span>${c || ""} places</span></div></a>`).join("")}</div><p style="margin-top:26px">Full district guides: ${guides}</p></section>`;
  add("/areas/", layout({ title: "Carmel, IN Districts and Areas: Browse by Part of Town", description: "Browse Carmel, IN restaurants, shops and services by area: the Arts & Design District, Carmel City Center, Midtown, Clay Terrace, Old Meridian, the Meridian Corridor and more.", urlPath: "/areas/", body, jsonld: [crumbsLD(crumbs)] }), "0.7");
}

// ---------- District guides (Arts & Design District, Carmel City Center): a hub page plus subpages per district ----------
// Data: src/data/districts.json. Content: src/content/districts/<district>/<page>.html (hub = index.html).
// In content, <!--table:slug,slug,...--> renders a table of listings (name, what, hours, phone) from places.json.
const DISTRICTS = fs.existsSync(path.join(SRC, "data/districts.json")) ? json("data/districts.json") : {};
const placeTable = (slugs) => {
  const rows = slugs.map(s => places.find(p => p.slug === s.trim())).filter(Boolean);
  return `<table><thead><tr><th>Place</th><th>What it is</th><th>Hours</th><th>Phone</th></tr></thead><tbody>${rows.map(p => `<tr><td><a href="/places/${p.slug}/">${esc(p.name)}</a></td><td>${esc(p.type)}${p.priceRange ? " &middot; " + esc(p.priceRange) : ""}</td><td>${esc(p.hours || "Varies, call ahead")}</td><td>${p.phone ? `<a href="tel:${p.phone.replace(/\D/g, "")}">${esc(p.phone)}</a>` : "&ndash;"}</td></tr>`).join("")}</tbody></table>`;
};
for (const [key, d] of Object.entries(DISTRICTS)) {
  const all = [{ slug: "", label: d.hubLabel || "Overview", ...d.hub }, ...d.pages];
  for (const pg of all) {
    const urlPath = `/${key}/${pg.slug ? pg.slug + "/" : ""}`;
    const crumbs = [["Home", "/"], [d.name, `/${key}/`], ...(pg.slug ? [[pg.label, urlPath]] : [])];
    let content = read(`content/districts/${key}/${pg.slug || "index"}.html`);
    content = content.replace(/<!--table:([^>]*?)-->/g, (m, list) => placeTable(list.split(",")));
    const toc = [...content.matchAll(/<h2 id="([^"]+)">(.*?)<\/h2>/g)];
    const subnav = `<nav class="district-nav" aria-label="${esc(d.name)} guide">${all.map(x => { const u = `/${key}/${x.slug ? x.slug + "/" : ""}`; return `<a href="${u}"${u === urlPath ? ' aria-current="page"' : ""}>${esc(x.label)}</a>`; }).join("")}</nav>`;
    const others = all.filter(x => x !== pg);
    const listings = (pg.listings || []).map(s => places.find(p => p.slug === s)).filter(Boolean);
    const glance = `<div class="pl-card"><h2>${esc(d.name)} at a glance</h2><dl>${d.glance.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl><p style="font-size:13px;margin:12px 0 0;color:var(--muted)">Details checked ${fmtDate(d.checked)}.</p></div>`;
    const body = pageHead(crumbs, esc(pg.h1), esc(pg.sub || ""), subnav, areaImg(d.area || d.name)) + `
<div class="wrap body-grid">
  <article class="prose">
    ${content}
    ${d.area && !pg.slug && AREA_COUNTS[d.area] ? `<p><a class="btn btn-ghost" href="/areas/${slugify(d.area)}/">See all ${AREA_COUNTS[d.area]} ${esc(d.name)} listings</a></p>` : ""}
    ${listings.length ? `<h2 id="listings">${esc(pg.listingsHeading || "Listings in our directory")}</h2><div class="listings district-listings">${listings.map(listingCard).join("")}</div>` : ""}
    ${(() => { const prem = places.filter(p => p.premium && (p.mentions || []).some(m => m.toLowerCase().startsWith(d.name.toLowerCase()))); return prem.length ? `<h2 id="featured-businesses">Featured ${esc(d.name)} businesses</h2><div class="listings district-listings">${prem.map(listingCard).join("")}</div>` : ""; })()}
    ${pg.faqs && pg.faqs.length ? `<section class="faq" id="faq"><h2>Frequently asked questions</h2>${pg.faqs.map(f => `<details><summary>${esc(f.q)}</summary><p>${f.a}</p></details>`).join("")}</section>` : ""}
    <div class="related"><h2>More in our ${esc(d.name)} guide</h2><ul class="guide-links">${others.map(x => `<li><a href="/${key}/${x.slug ? x.slug + "/" : ""}">${esc(x.h1)}</a></li>`).join("")}</ul></div>
    ${d.sources ? `<section class="sources"><h2 style="font-size:20px">Sources</h2><ul>${d.sources.map(s => `<li><a href="${esc(s.url)}" rel="noopener" target="_blank">${esc(s.name)}</a></li>`).join("")}</ul><p>Hours, menus and event dates change. Spot something out of date? Email <a href="mailto:${MAIL}">${MAIL}</a></p></section>` : ""}
    <div class="author-box"><span class="logo-tile"><svg width="36" height="36" viewBox="0 0 64 64"><use href="#logo"/></svg></span><span>Written by the Carmel List team, an independent local guide covering Carmel, Indiana. Not affiliated with ${esc(d.name)} or the City of Carmel.</span></div>
  </article>
  <aside><div class="sticky-rail">
    ${glance}
    ${toc.length ? `<nav class="toc" aria-label="On this page" style="margin-top:20px"><h2>On this page</h2><ol>${toc.map(m => `<li><a href="#${m[1]}">${m[2]}</a></li>`).join("")}${pg.faqs && pg.faqs.length ? '<li><a href="#faq">FAQ</a></li>' : ""}</ol></nav>` : ""}
  </div></aside>
</div>`;
    const ld = [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "WebPage", name: pg.title, description: pg.meta, url: SITE + urlPath, dateModified: d.checked, about: { "@type": d.schema || "Place", name: d.name, address: { "@type": "PostalAddress", ...(d.street ? { streetAddress: d.street } : {}), addressLocality: "Carmel", addressRegion: "IN", postalCode: d.zip, addressCountry: "US" } }, publisher: { "@id": SITE + "/#org" } }];
    if (pg.faqs && pg.faqs.length) ld.push({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: pg.faqs.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a.replace(/<[^>]+>/g, "") } })) });
    add(urlPath, layout({ title: pg.title, description: pg.meta, urlPath, body, jsonld: ld }), pg.slug ? "0.8" : "0.9", d.checked);
  }
}

// ---------- Forms ----------
const formPage = ({ urlPath, crumb, h1, sub, title, description, form, side, faqs = [] }) => {
  const crumbs = [["Home", "/"], [crumb, urlPath]];
  const faqHTML = faqs.length ? `<div class="prose" style="margin-top:36px"><h2 style="font-family:var(--serif);font-weight:500;font-size:26px">Frequently asked questions</h2>${faqs.map(f => `<h3 style="font-size:17px;margin:18px 0 4px">${f.q}</h3><p>${f.a}</p>`).join("")}</div>` : "";
  const body = pageHead(crumbs, h1, sub) + `<div class="wrap body-grid"><div>${form}${faqHTML}</div><aside><div class="sticky-rail">${side || sponsor("rect")}</div></aside></div>${newsletter}`;
  add(urlPath, layout({ title, description, urlPath, body, jsonld: [crumbsLD(crumbs), ...(faqs.length ? [{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a.replace(/<[^>]+>/g, "") } })) }] : [])] }), "0.5");
};
const hp = `<span class="hp"><label>Leave blank<input name="website_url_hp" tabindex="-1" autocomplete="off"></label></span>`;
const catOptions = CATS.filter(c => c.id !== "coming-soon" && c.id !== "nearby").map(c => `<option>${c.label}</option>`).join("");

const emailBox = (subject, intro, items, note) => `<div class="email-box">
  <p class="lede" style="margin-top:0">${intro}</p>
  <a class="btn btn-primary email-btn" href="mailto:${MAIL}?subject=${encodeURIComponent(subject)}">Email ${MAIL}</a>
  <h2 style="font-family:var(--serif);font-weight:500;font-size:24px;margin:28px 0 10px">What to include</h2>
  <ul class="tips">${items.map(t => `<li>${t}</li>`).join("")}</ul>
  <p style="color:var(--muted);margin-top:18px">${note}</p>
</div>`;
// Hero animation for /add-your-business/ and /advertise/: shoppers heading toward "Your business" (CSS in extra.css).
const BIZ_ANIM = `<svg class="biz-anim ra" viewBox="0 0 440 352" role="img" aria-label="Your business on a map with shoppers heading toward it"><g class="ra-p" style="animation-delay:0.00s"><path class="ra-trail" d="M63.0 80.5Q114.4 86.6 142.7 130.0"/><circle cx="46" cy="61" r="7" class="ra-body"/><path d="M35 80a11 10 0 0 1 22 0z" class="ra-body"/><g class="ra-heart" style="animation-delay:0.00s"><path transform="translate(56 46)" d="M0 3C-2-1-8 0-7 4c0 3 4 5 7 8 3-3 7-5 7-8 1-4-5-5-7-1z"/></g></g><g class="ra-p" style="animation-delay:0.30s"><path class="ra-trail" d="M380.4 91.5Q333.8 91.7 308.0 130.5"/><circle cx="398" cy="73" r="7" class="ra-body"/><path d="M387 92a11 10 0 0 1 22 0z" class="ra-body"/><g class="ra-heart" style="animation-delay:0.30s"><path transform="translate(408 58)" d="M0 3C-2-1-8 0-7 4c0 3 4 5 7 8 3-3 7-5 7-8 1-4-5-5-7-1z"/></g></g><g class="ra-p" style="animation-delay:0.60s"><path class="ra-trail" d="M85.5 287.4Q109.4 239.6 161.0 226.0"/><circle cx="70" cy="291" r="7" class="ra-body"/><path d="M59 310a11 10 0 0 1 22 0z" class="ra-body"/></g><g class="ra-p" style="animation-delay:0.90s"><path class="ra-trail" d="M356.2 283.7Q332.5 237.5 281.8 226.0"/><circle cx="372" cy="287" r="7" class="ra-body"/><path d="M361 306a11 10 0 0 1 22 0z" class="ra-body"/><g class="ra-heart" style="animation-delay:0.90s"><path transform="translate(382 272)" d="M0 3C-2-1-8 0-7 4c0 3 4 5 7 8 3-3 7-5 7-8 1-4-5-5-7-1z"/></g></g><g class="ra-p" style="animation-delay:1.20s"><path class="ra-trail" d="M140.8 54.8Q183.5 80.5 189.1 130.0"/><circle cx="130" cy="29" r="7" class="ra-body"/><path d="M119 48a11 10 0 0 1 22 0z" class="ra-body"/></g><g class="ra-p" style="animation-delay:1.50s"><path class="ra-trail" d="M41.9 194.2Q89.0 212.0 132.0 186.0"/><circle cx="22" cy="187" r="7" class="ra-body"/><path d="M11 206a11 10 0 0 1 22 0z" class="ra-body"/></g><g class="ra-p" style="animation-delay:1.80s"><path class="ra-trail" d="M176.6 303.1Q169.2 257.3 203.3 226.0"/><circle cx="170" cy="313" r="7" class="ra-body"/><path d="M159 332a11 10 0 0 1 22 0z" class="ra-body"/><g class="ra-heart" style="animation-delay:1.80s"><path transform="translate(180 298)" d="M0 3C-2-1-8 0-7 4c0 3 4 5 7 8 3-3 7-5 7-8 1-4-5-5-7-1z"/></g></g><g class="ra-p" style="animation-delay:2.10s"><path class="ra-trail" d="M306.4 56.3Q262.3 80.4 254.1 130.0"/><circle cx="318" cy="31" r="7" class="ra-body"/><path d="M307 50a11 10 0 0 1 22 0z" class="ra-body"/></g><g class="ra-p" style="animation-delay:2.40s"><path class="ra-trail" d="M398.1 197.8Q350.6 214.7 308.0 187.8"/><circle cx="418" cy="191" r="7" class="ra-body"/><path d="M407 210a11 10 0 0 1 22 0z" class="ra-body"/><g class="ra-heart" style="animation-delay:2.40s"><path transform="translate(428 176)" d="M0 3C-2-1-8 0-7 4c0 3 4 5 7 8 3-3 7-5 7-8 1-4-5-5-7-1z"/></g></g><g class="ra-p" style="animation-delay:2.70s"><path class="ra-trail" d="M270.5 303.4Q275.3 256.5 239.3 226.0"/><circle cx="278" cy="313" r="7" class="ra-body"/><path d="M267 332a11 10 0 0 1 22 0z" class="ra-body"/></g><g class="ra-card"><rect class="ra-ring" x="140" y="138" width="160" height="80" rx="16" style="animation-delay:0.0s"/><rect class="ra-ring" x="140" y="138" width="160" height="80" rx="16" style="animation-delay:1.2s"/><rect class="ra-ring" x="140" y="138" width="160" height="80" rx="16" style="animation-delay:2.4s"/><rect x="140" y="138" width="160" height="80" rx="16" fill="#fff"/><text x="220.0" y="168" text-anchor="middle" class="ra-name">Your business</text><rect x="180.0" y="180" width="80" height="18" rx="9" fill="#6430BA"/><text x="220.0" y="193" text-anchor="middle" class="ra-pill">FEATURED</text><path class="ra-pin" d="M220.0 130c-9-12-14-18-14-25a14 14 0 0 1 28 0c0 7-5 13-14 25z"/><circle cx="220.0" cy="105" r="5.5" fill="#09070F"/></g><text x="220.0" y="350" text-anchor="middle" class="ra-cap">Shoppers and families finding you in Carmel</text></svg>`;
const withAnim = (html) => html.replace(/<svg class="hero-mark"[\s\S]*?<\/svg>/, "").replace('<section class="page-head">', '<section class="page-head has-anim">');
// ---------- Add your business: Free vs Featured, free self-serve form, Stripe checkout ----------
const MENTION_OPTIONS = ["Arts & Design District guide", "Carmel City Center guide", "Restaurant guides", "Holiday and seasonal guides", "Kids and family guides", "Dog-friendly guide", "Senior living guide", "Our related services page", "Events roundups"];
const hoursInputs = () => `<fieldset class="hours-fields"><legend>Hours <span class="hint">Use a format like 9am-5pm, or type closed</span></legend><div class="hours-grid">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => `<label><span>${d}</span><input name="h_${d}" placeholder="${d === "Sun" ? "closed" : "9am-5pm"}" autocomplete="off"></label>`).join("")}</div><input type="hidden" name="hours"></fieldset>`;
const bizCoreFields = (descHint, minWords) => `
  <div class="row"><label>Business name *<input name="business_name" required maxlength="80"></label>
  <label>Category *<select name="category" required><option value="">Choose one</option>${CATS.filter(c => !["coming-soon", "nearby"].includes(c.id)).map(c => `<option value="${c.id}">${c.label}</option>`).join("")}</select></label></div>
  <div class="row"><label>Type of business *<input name="subcategory" required maxlength="60" placeholder="e.g. Sushi restaurant, HVAC, Pediatric dentist"></label>
  <label>Phone <span class="opt">(optional)</span><input name="phone" type="tel" placeholder="(317) 555-0123"></label></div>
  <label>Street address *<input name="address" required placeholder="123 Main St, Carmel, IN 46032"><span class="hint">Within about 50 miles of Carmel, IN. Include the ZIP code.</span></label>
  <label>Website<input name="website" type="url" placeholder="https://"></label>
  ${hoursInputs()}
  <label>Description * <span class="hint">${descHint} <span class="wc" data-min="${minWords}">0 words</span></span><textarea name="description" required data-minwords="${minWords}"></textarea></label>`;

{
  const urlPath = "/add-your-business/";
  const crumbs = [["Home", "/"], ["Add your business", urlPath]];
  const nPlaces = places.length;
  const nGuides = posts.length + Object.values(DISTRICTS).reduce((n, d) => n + 1 + d.pages.length, 0);
  const tick = '<svg class="ck" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.6 13.6 4.3 10.3l-1.2 1.2 4.5 4.5 9.4-9.4-1.2-1.2z"/></svg>';
  const no = '<span class="nx" aria-hidden="true">&ndash;</span>';
  const rows = [
    ["Your own listing page", tick, tick],
    ["Name, address, phone and hours", tick, tick],
    ["Description of your business", "Up to 150 words", "Up to 600 words"],
    ["Placement in your category and service pages", "Standard order", "<strong>Pinned to the top</strong>"],
    ["Featured badge on every card and page", no, tick],
    ["Logo on your listing", no, tick],
    ["Photo gallery", no, "<strong>Up to 10 photos</strong>"],
    ["Deals and specials box", no, tick],
    ["Book now / reservation button", no, tick],
    ["Facebook and Instagram links", no, tick],
    ["Mentions in related guides (Arts & Design District, City Center, holiday, kids and more)", no, tick],
    ["Website link and local citation that supports your local SEO", "Basic link", "<strong>Prominent link, plus links from related guides</strong>"],
    ["Goes live", "Usually within 1 to 2 days", "<strong>Right away</strong>"],
    ["Priority updates whenever your hours or info change", no, tick],
    ["Review before going live", "Automatic checks", "Personal setup by our team"]
  ];
  const faqs = [
    { q: "Is the free listing really free?", a: "Yes. A basic listing with your name, address, phone, hours and a short description is free. Fill out the form on this page and, if it passes our checks, it usually goes live within 1 to 2 days. Want more people to see it? A Featured listing goes live right away and gets a homepage spot and the top of its category." },
    { q: "What do I get with a Featured listing?", a: "Your business is pinned to the top of its category and service pages with a Featured badge, and your page gets your logo, up to 10 photos, a deals box, a booking button, social links, a longer write-up and mentions in related Carmel guides. You also get a link to your website from a trusted local Carmel site, plus a consistent local listing of your name, address and phone, the kind of local mentions that support your visibility in Google local search and send customers straight to your site." },
    { q: "How does Lifetime work?", a: "Lifetime is a single $49 payment at our founding price. Your listing stays Featured for as long as Carmel List runs, with no monthly bill. The founding price will go up as the site grows." },
    { q: "Can I cancel the monthly plan?", a: "Yes, anytime. Your listing goes back to a free listing at the end of the billing period, and nothing else changes." },
    { q: "What happens after I pay?", a: "Checkout takes you straight to a setup page where you upload your logo and photos and fill in your details. Your Featured listing goes through quick automatic checks and usually goes live within the hour." },
    { q: "My business is already listed. Can I upgrade it?", a: "Yes. Choose Featured, and on the setup page paste the link to your current listing. We upgrade that page instead of creating a new one." },
    { q: "Which businesses qualify?", a: "Businesses located in Carmel, or service businesses that regularly serve Carmel homes and companies, including nearby Fishers, Westfield, Zionsville, Noblesville and the north side of Indianapolis. We do not list adult businesses, gambling, or anything misleading." }
  ];
  const body = withAnim(pageHead(crumbs, "Get your business found in Carmel", "People search Carmel List every day for restaurants, services and things to do. List your business free, or get Featured and stand out from day one.",
    `${BIZ_ANIM}<div class="head-stats"><span><b>${nPlaces}</b> local listings</span><span><b>${nGuides}</b> local guides</span><span>Free basic listings</span><span>Featured from <b>$19</b>/mo</span></div>`)) + `
<section class="wrap biz-sec">
  <div class="plans">
    <div class="plan">
      <div class="plan-name">Free listing</div>
      <div class="plan-price"><b>$0</b></div>
      <p class="plan-sub">The basics, so locals can find you.</p>
      <ul class="plan-list"><li>${tick}<span>Your own listing page</span></li><li>${tick}<span>Name, address, phone and hours</span></li><li>${tick}<span>Short description</span></li><li>${tick}<span>Listed in your category</span></li></ul>
      <a class="btn btn-ghost plan-btn" href="#free-form">Create a free listing</a>
    </div>
    <div class="plan plan-featured">
      <div class="plan-flag">Founding price &middot; Most popular</div>
      <div class="plan-name">Featured listing</div>
      <div class="plan-price"><b>$19</b><span>/month</span><em>or $49 once for lifetime</em></div>
      <p class="plan-sub">Everything in Free, plus top placement and a page that sells for you.</p>
      <ul class="plan-list">${["<strong>Pinned to the top</strong> of your category", "Featured badge everywhere you appear", "Logo plus <strong>up to 10 photos</strong>", "Book now button and social links", "Deals and specials box", "Mentions in related Carmel guides", "Longer write-up, up to 600 words"].map(t => `<li>${tick}<span>${t}</span></li>`).join("")}</ul>
      <a class="btn btn-primary plan-btn" href="${PAY_FEATURED_MONTHLY}" rel="noopener">Get Featured for $19/month</a>
      <a class="btn btn-gold-ghost plan-btn" href="${PAY_FEATURED_LIFETIME}" rel="noopener">Or pay $49 once, Featured for life</a>
      <p class="plan-fine">${STRIPE_LIVE ? "Secure checkout by Stripe. Monthly plan cancels anytime. After checkout you'll upload your logo and photos." : "Online checkout opens soon. For now these buttons take you to our contact page, and we'll set up your Featured listing by email. Monthly plan cancels anytime."}</p>
    </div>
  </div>

  <h2 class="biz-h">Why businesses go Featured</h2>
  <div class="plan-why">
    <div><b>Top of the list</b><span>Featured listings show first in your category, ahead of the other ${nPlaces}+ businesses on Carmel List.</span></div>
    <div><b>Logo, photos, booking</b><span>Up to 10 photos, your logo and a Book now button turn your listing into a mini website.</span></div>
    <div><b>$49 one time</b><span>Pay once and stay Featured for as long as the site runs. No renewals, no contract.</span></div>
  </div>

  <h2 class="biz-h">Free vs. Featured, side by side</h2>
  <div class="table-wrap"><table class="compare-table plan-table"><thead><tr><th></th><th>Free</th><th>Featured</th></tr></thead><tbody>${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join("")}<tr><td><strong>Price</strong></td><td>$0</td><td><strong>$19/month</strong> or <strong>$49 lifetime</strong></td></tr></tbody></table></div>
  <div class="plan-cta-row"><a class="btn btn-primary" href="${PAY_FEATURED_MONTHLY}" rel="noopener">Get Featured for $19/month</a><a class="btn btn-gold-ghost" href="${PAY_FEATURED_LIFETIME}" rel="noopener">$49 lifetime</a><span>Founding price. It goes up as the site grows, so lock it in now.</span></div>
</section>

<section class="wrap body-grid biz-form-wrap" id="free-form">
  <div>
    <h2 class="biz-h" style="margin-top:0">Create your free listing</h2>
    <p class="lede" style="margin-top:0">Takes about two minutes. Listings that pass our automatic checks usually go live within the hour. Want photos, your logo and top placement? <a href="${PAY_FEATURED_MONTHLY}" rel="noopener">Go Featured</a> instead.</p>
    <form class="form biz-form" data-wl-form="Businesses" data-success="Thanks! Your listing is in. If it passes our checks it will usually go live within 1 to 2 days, and we'll email you the link.">
      ${bizCoreFields("25 to 150 words. What you do, who you serve, what makes you different.", 25)}
      <div class="row"><label>Your name<input name="contact_name" autocomplete="name"></label>
      <label>Your email * <span class="hint">Never published</span><input name="email" type="email" required autocomplete="email"></label></div>
      <input type="hidden" name="claim_listing">
      ${hp}
      <label class="check"><input type="checkbox" required> I own or manage this business, and the details are accurate.</label>
      <button class="btn btn-primary" type="submit">Submit free listing</button>
      <p class="status" role="status"></p>
    </form>
    <div class="prose" style="margin-top:40px"><h2 style="font-family:var(--serif);font-weight:500;font-size:26px">Frequently asked questions</h2>${faqs.map(f => `<h3 style="font-size:17px;margin:18px 0 4px">${f.q}</h3><p>${f.a}</p>`).join("")}</div>
  </div>
  <aside><div class="sticky-rail"><div class="info-card plan-side"><strong>Want to stand out?</strong><p>Featured businesses are pinned above every free listing in their category, with photos, a logo and a booking button.</p><a class="btn btn-primary" href="${PAY_FEATURED_MONTHLY}" rel="noopener">$19/month</a><a class="btn btn-gold-ghost" href="${PAY_FEATURED_LIFETIME}" rel="noopener">$49 lifetime</a><p class="plan-fine">Already listed? You can upgrade your existing page.</p></div></div></aside>
</section>${newsletter}`;
  add(urlPath, layout({
    title: "Add Your Business to Carmel List | Free & Featured Listings in Carmel, IN",
    description: "List your Carmel, IN business free, or get Featured from $19/month ($49 lifetime founding price): top placement, logo, 10 photos, booking button and guide mentions.",
    urlPath, body,
    jsonld: [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) },
      { "@context": "https://schema.org", "@type": "Service", name: "Carmel List Featured Listing", serviceType: "Local business advertising", description: "Featured business listing on CarmelList.com", provider: { "@type": "Organization", name: "Carmel List", url: SITE + "/" }, areaServed: { "@type": "City", name: "Carmel, IN" },
        offers: [{ "@type": "Offer", price: "19.00", priceCurrency: "USD", url: SITE + "/add-your-business/", availability: "https://schema.org/InStock" }, { "@type": "Offer", price: "49.00", priceCurrency: "USD", url: SITE + "/add-your-business/", availability: "https://schema.org/InStock" }] }]
  }), "0.8");
}

// ---------- Featured setup page (after Stripe checkout, noindex) ----------
{
  const urlPath = "/featured/setup/";
  const body = pageHead([["Home", "/"], ["Featured setup", urlPath]], "Set up your Featured listing", "Thank you for going Featured! Fill this out once and we'll build your listing. It usually goes live within the hour.") + `
<section class="wrap body-grid">
  <div>
    <div class="setup-paid" id="setup-paid" hidden><strong>Payment received.</strong> <span id="setup-plan"></span> Keep this page open until you hit submit.</div>
    <div class="setup-unpaid" id="setup-unpaid" hidden>Haven't checked out yet? <a href="${PAY_FEATURED_MONTHLY}">Get Featured for $19/month</a> or <a href="${PAY_FEATURED_LIFETIME}">$49 lifetime</a> first, then come back here.</div>
    <form class="form biz-form" id="featured-form" data-featured-form>
      <label>Already listed? Paste your current listing link <span class="hint">Optional. We'll upgrade that page.</span><input name="existing_listing" placeholder="https://carmellist.com/places/..."></label>
      ${bizCoreFields("60 to 600 words. Tell customers your story, services, specialties and what to expect.", 60)}
      <h3 class="setup-h">Logo and photos</h3>
      <label>Logo <span class="hint">PNG or JPG, square works best</span><input type="file" name="logo_file" accept="image/png,image/jpeg,image/webp"></label>
      <label>Photos <span class="hint">Up to 10. Storefront, interior, team, products, food. We resize them for fast loading.</span><input type="file" name="photo_files" accept="image/png,image/jpeg,image/webp" multiple></label>
      <div class="photo-previews" id="photo-previews"></div>
      <h3 class="setup-h">Extras</h3>
      <label>Current deal or special <span class="hint">e.g. 10% off your first visit</span><input name="deals" maxlength="200"></label>
      <label>Booking or reservation link<input name="booking_url" type="url" placeholder="https://"></label>
      <div class="row"><label>Facebook page<input name="facebook" type="url" placeholder="https://facebook.com/..."></label>
      <label>Instagram<input name="instagram" type="url" placeholder="https://instagram.com/..."></label></div>
      <fieldset class="mention-fields"><legend>Where should we mention you? <span class="hint">Pick any that fit your business</span></legend>${MENTION_OPTIONS.map(m => `<label class="check"><input type="checkbox" name="mention_in" value="${m}"> ${m}</label>`).join("")}</fieldset>
      <h3 class="setup-h">Your contact info <span class="hint">Never published</span></h3>
      <div class="row"><label>Your name *<input name="contact_name" required autocomplete="name"></label>
      <label>Email you used at checkout *<input name="email" type="email" required autocomplete="email"></label></div>
      ${hp}
      <button class="btn btn-primary" type="submit" id="featured-submit">Submit my Featured listing</button>
      <p class="status" role="status" id="featured-status"></p>
    </form>
  </div>
  <aside><div class="sticky-rail"><div class="info-card"><strong>What happens next</strong><ul class="tips"><li>Quick automatic checks on your details and photos</li><li>Your Featured listing goes live, usually within the hour</li><li>You're pinned to the top of your category</li><li>Need a change later? Email <a href="mailto:${MAIL}">${MAIL}</a></li></ul></div></div></aside>
</section>`;
  write("featured/setup/index.html", layout({ title: "Set Up Your Featured Listing | Carmel List", description: "Finish setting up your Featured listing on Carmel List.", urlPath, body, noindex: true })); EXTRA_KEEP.push("featured/setup/index.html");
}

formPage({
  urlPath: "/submit-event/", crumb: "Submit an event", h1: "Submit an Carmel event",
  sub: "Community events, fundraisers, grand openings, shows and classes in or near Carmel. Free to submit.",
  title: "Submit an Event | Carmel, IN Events Calendar",
  description: "Add your Carmel, Indiana event to the Carmel List events calendar for free. Community events, fundraisers, grand openings and more.",
  form: emailBox("Event for the Carmel List calendar", "Hosting something in Carmel? Email us the details below and we'll add it to the calendar for free.",
    ["Event name", "Date(s) and start and end time", "Venue name and street address", "Price, or free", "A short description of the event", "Link to the official event page or tickets", "A photo or flyer, if you have one (attach it)"],
    "Send events at least a week ahead when possible. We may lightly edit descriptions for length."),
  faqs: [
    { q: "What kinds of events do you list?", a: "Community festivals, concerts, markets, fundraisers, holiday events, grand openings, classes and family activities in Carmel or close by in Fishers, Westfield, Zionsville and Noblesville. Events should be open to the public." },
    { q: "Does it cost anything to add an event?", a: "No. Adding an event to the <a href=\"/events/\">Carmel events calendar</a> is free." },
    { q: "How far ahead should I send my event?", a: "At least a week ahead is best, and earlier for big seasonal events. We check event details against the official event page before publishing." },
    { q: "Can I update an event after it's listed?", a: "Yes. Email us the event name and what changed, such as a new date, time, venue or price, and we'll update the listing." }
  ],
  side: `<div class="info-card"><strong>Good to know</strong><ul class="tips"><li>Listing events is free</li><li>We focus on events in or near Carmel</li><li>Recurring events can go in one email</li></ul></div>`
});

// ---------- Advertise ----------
{
  const crumbs = [["Home", "/"], ["Advertise", "/advertise/"]];
  const spotsOpen = Math.max(0, 4 - places.filter(p => p.premium).length);
  const nPlaces = places.length, nEvents = events.length;
  const subj = encodeURIComponent("Advertising on Carmel List");
  const mailBtn = (cls = "btn btn-primary") => `<a class="${cls}" href="mailto:${MAIL}?subject=${subj}">Email ${MAIL}</a>`;
  const card = (t, d) => `<div class="ad-card"><svg class="ad-ico" viewBox="0 0 64 64" aria-hidden="true"><use href="#logo"/></svg><h3>${t}</h3><p>${d}</p></div>`;
  const faq = [
    ["Who reads Carmel List?", "People searching for Carmel, Indiana businesses, restaurants, things to do and events: residents, families who just moved to the area, people who work along the Meridian Street corridor and visitors planning a trip to the Arts & Design District or Carmel City Center."],
    ["How much does it cost?", "Rates depend on the placement, the category and how long you want to run. Email us with what you have in mind and we'll send current availability and pricing."],
    ["Are sponsored placements labeled?", "Yes. Every paid placement is clearly marked as sponsored, so readers can trust the rest of the guide and your brand gets the credibility of appearing alongside it."],
    ["Do I have to advertise to be listed?", "No. Basic listings are always free. Advertising is for businesses that want more visibility than a standard listing."],
    ["How fast can a campaign go live?", "Usually within a few business days of receiving your artwork, copy and link."]
  ];
  const body = withAnim(pageHead(crumbs, "Advertise on Carmel List", "Put your business in front of people actively searching for Carmel restaurants, services, things to do and events.",
    `${BIZ_ANIM}<div class="ad-hero-cta">${mailBtn("btn btn-primary ad-hero-btn")}</div>
  <div class="head-stats"><span><b>${nPlaces}</b> local listings</span><span><b>${CATS.filter(c => places.some(p => p.cat === c.id)).length}</b> categories</span><span><b>${nEvents}</b> upcoming events</span></div>`)) + `
<section class="wrap ad-sec">
  <div class="ad-intro"><p class="lede">Carmel List is the independent local guide to Carmel, Indiana. When someone looks up the best sushi near Main Street, a plumber in Hamilton County or what's happening at City Center this weekend, they land on our pages. Sponsoring Carmel List puts your business right where those decisions get made.</p></div>
  <div class="spot-box" id="featured-spots">
    <div class="spot-copy">
      <div class="spot-kicker">${spotsOpen > 0 ? `${spotsOpen} of 4 spots open` : "All 4 spots taken"} &middot; Buy online</div>
      <h2>Homepage Featured spots</h2>
      <p class="spot-price"><b>$19</b><span>/month</span><em>Cancel anytime</em></p>
      <p><strong>What it is:</strong> one of only four business cards in the &ldquo;Featured local businesses&rdquo; row on the Carmel List homepage. Your card shows your business name, what you do and your area, and links to your own Featured page.</p>
      <p><strong>Where it is:</strong> on the <a href="/#featured">homepage</a>, right under &ldquo;Explore by area&rdquo; and above the local guides. On phones it is a swipeable row. It is the first place on the site where visitors see local businesses.</p>
      <ul class="spot-list">${["A homepage spot, one of only four", "<strong>Pinned to the top</strong> of your category in the directory", "Your own page with logo and <strong>up to 10 photos</strong>", "Book now button, social links and a specials box", "Mentions in related Carmel guides", "A link to your website from a local Carmel site, which helps <strong>your local SEO</strong> and sends you customers", "<strong>Fast pass:</strong> live right away, no waiting in the free queue"].map(t => `<li>${t}</li>`).join("")}</ul>
      <a class="btn btn-primary spot-btn" href="${PAY_FEATURED_MONTHLY}" rel="noopener">Claim a Featured spot for $19/month</a>
      <p class="spot-fine">${STRIPE_LIVE ? "Secure checkout by Stripe. Right after checkout you'll add your details, logo and photos, and your listing usually goes live within the hour." : "Online checkout opens soon. For now this button takes you to our contact page, and we'll set up your Featured spot by email."} ${spotsOpen > 0 ? "Homepage spots are first come, first served." : "The four homepage spots are full right now, so new Featured businesses get everything else and the next homepage spot that opens."}</p>
    </div>
    <div class="spot-map" aria-hidden="true">
      <div class="smx-nav"><span class="smx-logo">Carmel<b>List</b></span><span class="smx-links"><i>Eat</i><i>Do</i><i>Services</i><i>Events</i></span></div>
      <div class="smx-hero"><span class="smx-kick">Your local guide</span><span class="smx-h">Discover Carmel&rsquo;s best <span class="smx-rot"><b>restaurants</b><b>weekend plans</b><b>local pros</b><b>events</b></span></span><span class="smx-search"><span class="smx-type">pizza near Main Street</span><em>Search</em></span></div>
      <div class="smx-chips"><span>&#127869; Eat &amp; drink</span><span>&#127915; Things to do</span><span>&#128736; Home services</span><span>&#128197; Events</span></div>
      <div class="sm-label">Events and directory</div>
      <div class="smx-ev"><div class="smx-evc"><span class="smx-evr"><b><em>SAT</em>Saturday morning farmers market</b><b><em>FRI</em>Live music on the plaza</b><b><em>SUN</em>Gallery walk on Main Street</b></span></div><div class="smx-area"><strong>City Center</strong><small>${AREA_COUNTS["Carmel City Center"] || 0} places</small></div><div class="smx-area"><strong>Arts District</strong><small>${AREA_COUNTS["Arts & Design District"] || 0} places</small></div></div>
      <div class="sm-feat"><em>Featured local businesses</em><div class="sm-cards"><span class="smc smc-you"><em class="smb">&#9733; Featured</em><b class="smr" style="animation-delay:0.0s"><i>&#127807;</i><strong>Monon Lawn Care</strong><small>Lawn care</small></b><b class="smr" style="animation-delay:3.0s"><i>&#129360;</i><strong>Sugar &amp; Crumb Bakery</strong><small>Bakery</small></b><b class="smr" style="animation-delay:6.0s"><i>&#128295;</i><strong>Peak Plumbing Co.</strong><small>Plumbing</small></b><b class="smr" style="animation-delay:9.0s"><i>&#11088;</i><strong>Your business here</strong><small>$19/month</small></b></span><span class="smc"><em class="smb">&#9733; Featured</em><b class="smr" style="animation-delay:0.6s"><i>&#9749;</i><strong>Main Street Coffee</strong><small>Coffee</small></b><b class="smr" style="animation-delay:3.6s"><i>&#128135;</i><strong>Midtown Hair Studio</strong><small>Salon</small></b><b class="smr" style="animation-delay:6.6s"><i>&#129463;</i><strong>Rangeline Family Dental</strong><small>Dentist</small></b><b class="smr" style="animation-delay:9.6s"><i>&#127829;</i><strong>Old Mill Pizza</strong><small>Pizza</small></b></span><span class="smc"><em class="smb">&#9733; Featured</em><b class="smr" style="animation-delay:1.2s"><i>&#128054;</i><strong>Happy Tails Grooming</strong><small>Pet care</small></b><b class="smr" style="animation-delay:4.2s"><i>&#127968;</i><strong>Hamilton County Roofing</strong><small>Roofing</small></b><b class="smr" style="animation-delay:7.2s"><i>&#127947;</i><strong>Ridge Fitness Studio</strong><small>Fitness</small></b><b class="smr" style="animation-delay:10.2s"><i>&#127860;</i><strong>Old Town Bistro</strong><small>Restaurant</small></b></span><span class="smc"><em class="smb">&#9733; Featured</em><b class="smr" style="animation-delay:1.7999999999999998s"><i>&#128663;</i><strong>Shine Auto Detailing</strong><small>Detailing</small></b><b class="smr" style="animation-delay:4.8s"><i>&#127800;</i><strong>Petal &amp; Stem Florist</strong><small>Florist</small></b><b class="smr" style="animation-delay:7.8s"><i>&#127912;</i><strong>Brushstroke Art Studio</strong><small>Art classes</small></b><b class="smr" style="animation-delay:10.8s"><i>&#10052;</i><strong>Cool Breeze HVAC</strong><small>HVAC</small></b></span></div><span class="sm-cursor"></span><span class="sm-pop">+38 views today</span></div>
      <div class="sm-label">Latest news</div>
      <div class="smx-news"><div class="smx-nwin"><div class="smx-nlist"><div class="smx-n"><i>&#129374;</i><span><b>Best brunch spots in Carmel</b><small>Guide &middot; 6 min read</small></span></div><div class="smx-n"><i>&#127878;</i><span><b>What&rsquo;s open on New Year&rsquo;s Day</b><small>Holidays &middot; 3 min read</small></span></div><div class="smx-n"><i>&#128694;</i><span><b>Riding the Monon Greenway: a local&rsquo;s guide</b><small>Outdoors &middot; 5 min read</small></span></div><div class="smx-n"><i>&#127914;</i><span><b>Things to do this weekend in Carmel</b><small>Weekend &middot; 4 min read</small></span></div><div class="smx-n"><i>&#129374;</i><span><b>Best brunch spots in Carmel</b><small>Guide &middot; 6 min read</small></span></div></div></div></div>
      <p>Where your card appears on the homepage</p>
    </div>
  </div>
  <h2 class="ad-h">Why sponsor Carmel List</h2>
  <div class="ad-grid">
    ${card("High-intent local readers", "Our visitors aren't scrolling past. They're looking for a place to eat, a service to hire or something to do in Carmel, right now.")}
    ${card("100% Carmel focused", "No wasted reach across all of metro Indianapolis. Every page is about Carmel and the districts within it, from Main Street to City Center to Clay Terrace.")}
    ${card("A trusted, uncluttered guide", "We keep the site clean, with no pop-ups and no wall of banner ads. A sponsor stands out instead of getting lost.")}
  </div>
  <h2 class="ad-h">Ways to sponsor</h2>
  <div class="ad-grid ad-grid-2">
    ${card("Directory sponsor", "Become the presenting sponsor of the Carmel List directory or one category, like Eat and Drink, Home services or Health and medical, with your brand at the top of the page.")}
    ${card("Featured listing", "Pin your business to the top of its category with your logo, photos, a booking button and a link to your website that supports your local SEO. It also skips the free listing queue. $19/month, and you can <a href=\"#featured-spots\">buy it online</a> in two minutes.")}
    ${card("Sponsored guide", "A dedicated, clearly labeled article about your business, menu, opening or offer, written for local readers and promoted across the site.")}
    ${card("Events calendar sponsor", "Promote your event or venue at the top of the Carmel events calendar, a go-to page for things to do.")}
    ${card("Guest article", `Publish one clearly labeled article about your business, service or area of expertise, written for local readers and reviewed by our team before it goes live. $49 one time. <a href="${PAY_GUEST_ARTICLE}">Start a guest article</a>.`)}
  </div>
  <p class="ad-note">Have something else in mind? Grand openings, seasonal promotions and multi-location packages are welcome. Just ask.</p>
  <h2 class="ad-h">How it works</h2>
  <ul class="ad-steps">
    <li><strong>Email us</strong><span>Tell us about your business and which placement interests you.</span></li>
    <li><strong>Get rates and availability</strong><span>We'll reply with current pricing and open dates, usually within one business day.</span></li>
    <li><strong>Go live</strong><span>Send your logo, copy and link, and your placement launches within a few business days.</span></li>
  </ul>
  <div class="ad-contact">
    <div><h2>Let's get your business in front of Carmel</h2><p>Email us at <a href="mailto:${MAIL}?subject=${subj}">${MAIL}</a> and include your business name, website, the placement you're interested in and your ideal start date.</p></div>
    ${mailBtn("btn btn-primary ad-hero-btn")}
  </div>
  <h2 class="ad-h">Questions</h2>
  <div class="ad-faq">${faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join("")}</div>
  <p class="ad-note" style="margin-top:28px">Just want a free listing? <a href="/add-your-business/">Add your business here</a>.</p>
</section>`;
  const ld = [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) }];
  add("/advertise/", layout({ title: "Advertise on Carmel List | Sponsor the Carmel, IN Directory", description: "Sponsor the Carmel List directory and reach people searching for Carmel, Indiana restaurants, businesses, services and events. Email us for rates.", urlPath: "/advertise/", body, jsonld: ld }), "0.6");
}

// ---------- Jobs board: free community job listings pulled from employers' official job feeds, plus $19/month posts ----------
const jobCats = [...new Set(allJobs.map(j => j.category))].sort((a, b) => allJobs.filter(j => j.category === b).length - allJobs.filter(j => j.category === a).length);
const jobPostSide = `<div class="info-card job-cta"><strong>Hiring in Carmel?</strong><p>Put your opening in front of locals looking for work close to home. Featured job posts sit at the top of the board and your city and category pages.</p><a class="btn btn-primary" href="/jobs/post/">Post a job for $19/month</a><p class="hint" style="margin-top:10px">Cancel anytime. Most posts go live within a day.</p></div>`;
const jobsIntroNote = `<p class="hint">Every listing links to the employer's own careers page or application, so you always apply directly with them. Local businesses post their own openings here too. We never charge job seekers.</p>`;
const JOB_DISCLAIMER = `<div class="job-disclaimer"><strong>About this job board</strong><p>Carmel List is an independent community guide, not an employer, staffing agency or recruiter. We don't make hiring decisions, and we can't promise that any job is still open or that details like pay and schedule haven't changed. Always confirm the details with the employer before you apply or accept an offer. Employers are responsible for their own posts and for following equal employment opportunity laws.</p><p><strong>Stay safe:</strong> real employers never ask you to pay to apply, buy equipment up front, cash a check for them or share your Social Security or bank details before a real offer. If a post looks wrong, <a href="mailto:${MAIL}?subject=Report%20a%20job%20post">tell us</a> and we'll take a look within one business day.</p></div>`;
const jobList = (list, empty) => list.length ? `<div class="jobs-list" id="jobs-list">${list.map(jobCard).join("")}</div>` : `<p class="empty">${empty}</p>`;
const JOB_FAQ = [
  { q: "Where do these job listings come from?", a: "Local businesses post their openings directly, and we add a handful of big local employers that are always hiring, like schools, hospitals, city government and grocery stores in Carmel, Fishers, Westfield, Zionsville and Noblesville. Every listing links to the employer's own careers page or application, and you apply with them directly." },
  { q: "Does it cost anything to apply?", a: "No. The Carmel List job board is free for job seekers, always. We never ask job seekers for payment or personal information." },
  { q: "How often is the job board updated?", a: "New posts from local businesses go up as they come in, usually within one business day, and we check our always-hiring listings regularly so every link still leads to real openings." },
  { q: "How can my business post a job?", a: "Local businesses can post a Featured job for $19 a month. Featured jobs are pinned to the top of the board and your city and category pages, and link straight to your application page or email." }
];
const salaryLD = (t) => { if (!t) return null; const m = String(t).replace(/,/g, "").match(/\$?(\d+(?:\.\d+)?)(?:\s*[-–to]+\s*\$?(\d+(?:\.\d+)?))?\s*(?:\/|per|an?)\s*(hour|hr|year|yr|annually|week|month)/i); if (!m) return null; const unit = /h/i.test(m[3]) ? "HOUR" : /w/i.test(m[3]) ? "WEEK" : /mo/i.test(m[3]) ? "MONTH" : "YEAR"; return { "@type": "MonetaryAmount", currency: "USD", value: { "@type": "QuantitativeValue", ...(m[2] ? { minValue: +m[1], maxValue: +m[2] } : { value: +m[1] }), unitText: unit } }; };
const faqSection = (faqs) => `<section class="pl-section"><h2>Frequently asked questions</h2><div class="faq" style="margin-top:0">${faqs.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join("")}</div></section>`;
const faqLD = (faqs) => ({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faqs.map(f => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) });

{
  // Hub
  {
    const urlPath = "/jobs/";
    const crumbs = [["Home", "/"], ["Jobs", urlPath]];
    const cityCounts = JOB_CITIES.map(c => [c, allJobs.filter(j => j.city === c).length]).filter(x => x[1]);
    const body = pageHead(crumbs, "Jobs in Carmel, IN", `Local openings in Carmel, Fishers, Westfield, Zionsville and Noblesville. Free for job seekers, always.`) + `
<section class="wrap body-grid">
  <div>
    <p class="lede" style="margin-top:0">Looking for work close to home? We built this job board as a helping hand for our neighbors. It gathers openings from local businesses and big employers that are always hiring, so you can keep your commute short. Browse by city or field, click a job to learn more, and apply directly with the employer.</p>
    <div class="jobs-filter">
      <input type="search" id="jobs-q" placeholder="Search job title or company" aria-label="Search jobs">
      <select id="jobs-city" aria-label="City"><option value="">All cities</option>${cityCounts.map(([c, n]) => `<option>${esc(c)}</option>`).join("")}</select>
      <select id="jobs-cat" aria-label="Field"><option value="">All fields</option>${jobCats.map(c => `<option>${esc(c)}</option>`).join("")}</select>
    </div>
    <p class="jobs-count" id="jobs-count">${allJobs.length} jobs</p>
    ${jobList(allJobs, "No openings right now. Check back soon.")}
    ${jobsIntroNote}
    <h2>Browse jobs by city</h2>
    <div class="chip-row">${cityCounts.map(([c, n]) => `<a class="chip" href="/jobs/${slugify(c)}/">Jobs in ${esc(c)} <b>${n}</b></a>`).join("")}</div>
    <h2>Browse jobs by field</h2>
    <div class="chip-row">${jobCats.filter(c => c !== "Other").map(c => `<a class="chip" href="/jobs/field/${slugify(c)}/">${esc(c)} <b>${allJobs.filter(j => j.category === c).length}</b></a>`).join("")}</div>
    ${faqSection(JOB_FAQ)}
    ${JOB_DISCLAIMER}
  </div>
  <aside><div class="sticky-rail">${jobPostSide}<div class="info-card"><strong>Job hunting tips</strong><ul class="tips"><li>Apply on the employer's own site, never through a stranger's link</li><li>Real employers never ask you to pay to apply</li><li>Search by your city to keep your commute short</li></ul></div></div></aside>
</section>`;
    const ld = [crumbsLD(crumbs), faqLD(JOB_FAQ), { "@context": "https://schema.org", "@type": "ItemList", name: "Jobs in Carmel, IN", itemListElement: allJobs.slice(0, 50).map((j, i) => ({ "@type": "ListItem", position: i + 1, url: `${SITE}/jobs/${j.slug}/`, name: j.title })) }];
    add(urlPath, layout({ title: `Jobs in Carmel, IN: Local Job Board | Carmel List`, description: `Find jobs in Carmel, Fishers, Westfield, Zionsville and Noblesville, IN from local businesses and employers that are always hiring. Free for job seekers; apply directly with the employer.`, urlPath, body, jsonld: ld }), "0.9");
  }
  // City pages
  JOB_CITIES.forEach(c => {
    const list = allJobs.filter(j => j.city === c); if (!list.length) return;
    const urlPath = `/jobs/${slugify(c)}/`; const crumbs = [["Home", "/"], ["Jobs", "/jobs/"], [c, urlPath]];
    const cats = [...new Set(list.map(j => j.category))];
    const faqs = [{ q: `Who is hiring in ${c}, IN right now?`, a: `Employers with openings in ${c} on our board include ${[...new Set(list.map(j => j.company))].slice(0, 8).join(", ")}. Local businesses add new posts all the time.` }, ...JOB_FAQ.slice(0, 2)];
    const body = pageHead(crumbs, `Jobs in ${c}, IN`, `Local job openings in ${c}, Indiana, from area businesses and big employers that are always hiring.`) + `
<section class="wrap body-grid"><div>
  <p class="lede" style="margin-top:0">${JOB_CITY_TEXT[c]} Here's every opening in ${c} on our board. Apply directly with each employer.</p>
  ${jobList(list, "")}
  ${jobsIntroNote}
  <h2>More local jobs</h2><div class="chip-row">${JOB_CITIES.filter(x => x !== c && allJobs.some(j => j.city === x)).map(x => `<a class="chip" href="/jobs/${slugify(x)}/">Jobs in ${esc(x)}</a>`).join("")}<a class="chip" href="/jobs/">All jobs</a></div>
  ${faqSection(faqs)}
  ${JOB_DISCLAIMER}
</div><aside><div class="sticky-rail">${jobPostSide}<div class="info-card"><strong>Fields hiring in ${esc(c)}</strong><ul class="tips">${cats.slice(0, 8).map(x => `<li><a href="/jobs/field/${slugify(x)}/">${esc(x)}</a></li>`).join("")}</ul></div></div></aside></section>`;
    add(urlPath, layout({ title: `Jobs in ${c}, IN | Carmel List Job Board`, description: `Find jobs in ${c}, Indiana from local businesses and employers that are always hiring. Free for job seekers; apply directly with the employer.`, urlPath, body, jsonld: [crumbsLD(crumbs), faqLD(faqs)] }), "0.8");
  });
  // Field pages
  jobCats.filter(c => c !== "Other").forEach(cat => {
    const list = allJobs.filter(j => j.category === cat); if (list.length < 1) return;
    const urlPath = `/jobs/field/${slugify(cat)}/`; const crumbs = [["Home", "/"], ["Jobs", "/jobs/"], [cat, urlPath]];
    const body = pageHead(crumbs, `${cat} jobs in Carmel, IN`, `${cat} openings in Carmel and nearby Fishers, Westfield, Zionsville and Noblesville.`) + `
<section class="wrap body-grid"><div>
  ${jobList(list, "")}
  ${jobsIntroNote}
  <h2>Other fields</h2><div class="chip-row">${jobCats.filter(x => x !== cat && x !== "Other").map(x => `<a class="chip" href="/jobs/field/${slugify(x)}/">${esc(x)}</a>`).join("")}</div>
  ${JOB_DISCLAIMER}
</div><aside><div class="sticky-rail">${jobPostSide}</div></aside></section>`;
    add(urlPath, layout({ title: `${cat} Jobs in Carmel, IN | Carmel List Job Board`, description: `${cat} jobs in Carmel, Fishers, Westfield, Zionsville and Noblesville, IN from local employers. Free for job seekers; apply directly with the employer.`, urlPath, body, jsonld: [crumbsLD(crumbs)] }), "0.7");
  });
  // Job detail pages with JobPosting schema
  allJobs.forEach(j => {
    const urlPath = `/jobs/${j.slug}/`; const crumbs = [["Home", "/"], ["Jobs", "/jobs/"], [j.city, `/jobs/${slugify(j.city)}/`], [j.title, urlPath]];
    const desc = String(j.description || "").trim();
    const paras = desc ? desc.split(/\n{1,}/).map(s => s.trim()).filter(Boolean).slice(0, 40) : [];
    const similar = allJobs.filter(x => x.slug !== j.slug && (x.category === j.category || x.company === j.company)).slice(0, 6);
    const placeLink = places.find(p => p.name.toLowerCase() === String(j.company).toLowerCase());
    const valid = new Date(Date.parse(j.posted) + 60 * 864e5).toISOString().slice(0, 10);
    const ld = { "@context": "https://schema.org", "@type": "JobPosting", title: j.title, description: paras.length ? paras.map(p => `<p>${esc(p)}</p>`).join("") : `<p>${esc(j.title)} at ${esc(j.company)} in ${esc(j.city)}, IN.</p>`, datePosted: j.posted, validThrough: valid + "T23:59:59-05:00", hiringOrganization: { "@type": "Organization", name: j.company, ...(j.website ? { sameAs: j.website } : {}) }, jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: j.city, addressRegion: "IN", addressCountry: "US" } }, directApply: false, ...(salaryLD(j.salary || j.pay) ? { baseSalary: salaryLD(j.salary || j.pay) } : {}), ...(j.type ? { employmentType: /part/i.test(j.type) ? "PART_TIME" : /contract|temp/i.test(j.type) ? "CONTRACTOR" : /intern/i.test(j.type) ? "INTERN" : "FULL_TIME" } : {}) };
    const body = pageHead(crumbs, j.title, `${esc(j.company)} · ${esc(j.city)}, IN${j.type ? " · " + esc(j.type) : ""}`, `<p class="job-head-meta">${jobWhen(j)} &middot; ${esc(j.category)}</p>`) + `
<section class="wrap body-grid"><div>
  <div class="job-apply-box"><div><strong>${esc(j.title)}</strong><span>${esc(j.company)}${placeLink ? ` &middot; <a href="/places/${placeLink.slug}/">See their listing</a>` : ""}</span></div><a class="btn btn-primary" href="${esc(j.url)}" rel="nofollow noopener" target="_blank">${j.evergreen ? "See openings" : "Apply"} on ${esc(j.company)}'s site</a></div>
  ${(j.more_roles || []).length ? `<p class="job-also">Also hiring at this location: ${j.more_roles.map(r => `<a href="#${slugify(r.title)}">${esc(r.title)}</a>`).join(", ")}</p>` : ""}
  ${j.salary ? `<p><strong>Pay:</strong> ${esc(j.salary)}</p>` : ""}
  <div class="job-desc">${paras.length ? paras.map(p => p.startsWith("• ") ? `<p class="job-li">${esc(p.slice(2))}</p>` : `<p>${esc(p)}</p>`).join("") : `<p>See the full job description and requirements on ${esc(j.company)}'s site.</p>`}</div>
  <p class="hint">${j.evergreen ? `Summary written by Carmel List from ${esc(j.company)}'s careers page (checked ${esc(j.verified_on || j.posted)}). Openings change, so see their site for current positions.` : `Posted by ${esc(j.company)}.`} Carmel List isn't the employer and never charges job seekers.</p>${j.how_to_apply ? `<p><strong>How to apply:</strong> ${esc(j.how_to_apply)}</p>` : ""}
  <p><a class="btn btn-primary" href="${esc(j.url)}" rel="nofollow noopener" target="_blank">Apply now</a></p>
  ${(j.more_roles || []).map(r => `<section class="job-role" id="${slugify(r.title)}"><h2>${esc(r.title)}</h2>
  ${r.salary ? `<p><strong>Pay:</strong> ${esc(r.salary)}</p>` : ""}
  <div class="job-desc">${r.description.split("\n").map(x => x.trim()).filter(Boolean).map(x => x.startsWith("• ") ? `<p class="job-li">${esc(x.slice(2))}</p>` : `<p>${esc(x)}</p>`).join("")}</div>
  <p><a class="btn btn-primary" href="${esc(r.url)}" rel="nofollow noopener" target="_blank">Apply for ${esc(r.title)}</a></p></section>`).join("\n  ")}
  <p class="hint"><a href="mailto:${MAIL}?subject=${encodeURIComponent("Report a job post: " + j.title + " at " + j.company)}">Report this job</a> if it's filled, wrong or looks suspicious.</p>
  ${similar.length ? `<h2>Similar jobs nearby</h2>${jobList(similar, "")}` : ""}
  ${JOB_DISCLAIMER}
</div><aside><div class="sticky-rail"><div class="info-card"><strong>More jobs</strong><ul class="tips"><li><a href="/jobs/${slugify(j.city)}/">All jobs in ${esc(j.city)}</a></li><li><a href="/jobs/field/${slugify(j.category)}/">${esc(j.category)} jobs</a></li><li><a href="/jobs/">The full job board</a></li></ul></div>${jobPostSide}</div></aside></section>`;
    add(urlPath, layout({ title: `${j.title} at ${j.company} in ${j.city}, IN | Carmel Jobs`, description: (j.evergreen ? `${j.company} is hiring ${j.title.toLowerCase()} in ${j.city}, IN on an ongoing basis. See what the role involves and how to apply directly with the employer.` : `${j.company} is hiring a ${j.title} in ${j.city}, IN. See details and apply directly with the employer.`).slice(0, 300), urlPath, body, jsonld: j.evergreen ? [crumbsLD(crumbs)] : [crumbsLD(crumbs), ld] }), "0.5", j.posted || BUILD_DATE);
  });
}
// Post a job (sales page) and setup form (after Stripe checkout)
{
  const urlPath = "/jobs/post/"; const crumbs = [["Home", "/"], ["Jobs", "/jobs/"], ["Post a job", urlPath]];
  const faqs = [
    { q: "How much does it cost to post a job?", a: "A Featured job post is $19 a month, and you can cancel anytime. You can list one opening, or send us a few openings from the same business, and we'll keep them up while your subscription is active." },
    { q: "How fast does my job go live?", a: "Most job posts go live within one business day after you check out and send us the details." },
    { q: "Where does my job show up?", a: "Featured jobs are pinned at the top of the Carmel job board and your city and field pages, get their own job page that Google can show in job search, and link straight to your application page or email." },
    { q: "What kinds of jobs can I post?", a: "Real openings at businesses in or near Carmel, Fishers, Westfield, Zionsville and Noblesville: full-time, part-time, seasonal and internships. No commission-only schemes, MLMs or jobs that charge applicants." }
  ];
  const body = pageHead(crumbs, "Post a job in Carmel", "Reach locals looking for work close to home. Featured job posts are $19 a month.") + `
<section class="wrap body-grid"><div>
  <p class="lede" style="margin-top:0">Hiring for your restaurant, shop, office or practice? The Carmel List job board helps neighbors find work right here in Carmel and Hamilton County. Post your opening and it lands in front of people who already live nearby.</p>
  <div class="plan-card job-plan"><div class="plan-price">$19<span>/month</span></div><ul class="spot-list"><li>Pinned at the top of the job board, plus your city and field pages</li><li>Your own job page, set up for Google job search</li><li>Direct link to your application page or email</li><li>Your business name and logo on the post</li><li>Cancel anytime</li></ul><a class="btn btn-primary plan-btn" href="${PAY_JOB_POST}" rel="noopener">Post a job for $19/month</a><p class="hint">${STRIPE_JOB_POST ? "After checkout you'll land on a short form for your job details." : "Online checkout opens soon. For now this button takes you to our contact page, and we'll set up your job post by email."}</p></div>
  <h2>How it works</h2><ul class="tips"><li><strong>Check out</strong> securely online ($19/month).</li><li><strong>Send your job details</strong> on the next page: title, pay, schedule, description and how to apply.</li><li><strong>We publish it</strong>, usually within one business day, and email you the link.</li></ul>
  <h2 id="posting-guidelines">Posting guidelines</h2>
  <ul class="tips"><li>One real, open position per post, at a business in or near Carmel, Fishers, Westfield, Zionsville or Noblesville.</li><li>Include the pay or pay range when you can. Posts with pay get far more clicks.</li><li>No commission-only or "be your own boss" offers, MLMs, adult work, or anything that asks applicants to pay, buy products or share bank details.</li><li>Your post must follow federal and Indiana equal employment opportunity laws. No preferences based on race, color, religion, sex, national origin, age, disability or other protected traits.</li><li>We may edit posts for length and clarity, and we can decline or remove any post that doesn't fit these guidelines. If we decline a post before it goes live, we refund you.</li></ul>
  <h2>Billing</h2>
  <p>Job posts are $19 a month, billed through Stripe. Your post stays up while your subscription is active. Filled the role? Email us and we'll swap in a new opening or take the post down, and you can cancel anytime so you aren't billed again. We don't offer partial-month refunds after a post has gone live.</p>
  ${faqSection(faqs)}
</div><aside><div class="sticky-rail"><div class="info-card"><strong>Already have a Featured listing?</strong><p>Featured businesses can add a job post too. Mention your listing on the form and we'll link the two.</p></div></div></aside></section>`;
  add(urlPath, layout({ title: "Post a Job in Carmel, IN ($19/month) | Carmel List", description: "Post your job opening on the Carmel List job board for $19 a month. Reach locals in Carmel, Fishers, Westfield, Zionsville and Noblesville looking for work close to home.", urlPath, body, jsonld: [crumbsLD(crumbs), faqLD(faqs), { "@context": "https://schema.org", "@type": "Service", name: "Featured job post", serviceType: "Job advertising", description: "A Featured job post on the Carmel List job board", provider: { "@type": "Organization", name: "Carmel List", url: SITE + "/" }, areaServed: { "@type": "City", name: "Carmel, IN" }, offers: { "@type": "Offer", price: "19.00", priceCurrency: "USD", url: SITE + "/jobs/post/", availability: "https://schema.org/InStock" } }] }), "0.6");
}
{
  const urlPath = "/jobs/post/setup/";
  const body = pageHead([["Home", "/"], ["Jobs", "/jobs/"], ["Job details", urlPath]], "Send us your job details", "Thanks for posting with Carmel List! Fill this out and we'll publish your job, usually within one business day.") + `
<section class="wrap body-grid"><div>
  <div class="setup-paid" id="job-paid" hidden><strong>Payment received.</strong> Keep this page open until you hit submit.</div>
  <div class="setup-unpaid" id="job-unpaid" hidden>Haven't checked out yet? <a href="${PAY_JOB_POST}">Post a job for $19/month</a> first, then come back here.</div>
  <form class="form biz-form" data-wl-form="Job" id="job-form" data-success="Thanks! We'll review your job post and publish it within one business day, then email you the link.">
    <div class="row"><label>Job title *<input name="job_title" required maxlength="120"></label><label>Business name *<input name="business_name" required maxlength="120"></label></div>
    <div class="row"><label>City *<select name="city" required>${JOB_CITIES.map(c => `<option>${c}</option>`).join("")}<option>Other nearby city</option></select></label><label>Street address <span class="hint">Where the work happens</span><input name="address" maxlength="200"></label></div>
    <div class="row"><label>Job type *<select name="job_type" required><option>Full-time</option><option>Part-time</option><option>Seasonal</option><option>Contract</option><option>Internship</option></select></label><label>Pay <span class="hint">e.g. $18-22/hour or $65,000/year</span><input name="pay" maxlength="80"></label></div>
    <label>Job description * <span class="hint">Duties, schedule, requirements and perks</span><textarea name="description" rows="9" required minlength="200" maxlength="6000"></textarea></label>
    <div class="row"><label>How to apply: link <span class="hint">Your application page</span><input name="apply_url" type="url" placeholder="https://"></label><label>Or apply by email<input name="apply_email" type="email"></label></div>
    <div class="row"><label>Your website<input name="website" type="url" placeholder="https://"></label><label>Logo link <span class="hint">Optional, or email it to us</span><input name="logo_url" type="url" placeholder="https://"></label></div>
    <label>Anything else? <span class="hint">More openings, a start date, or your Featured listing</span><textarea name="notes" rows="3" maxlength="1500"></textarea></label>
    <h3 class="setup-h">Your contact info <span class="hint">Never published</span></h3>
    <div class="row"><label>Your name *<input name="contact_name" required autocomplete="name"></label><label>Email you used at checkout *<input name="email" type="email" required autocomplete="email"></label></div>
    <label class="check"><input type="checkbox" name="agree" value="yes" required> This is a real, open position, and it follows the <a href="/jobs/post/#posting-guidelines" target="_blank">posting guidelines</a> and equal employment opportunity laws.</label>
    <input type="hidden" name="session_id" id="job-session">
    ${hp}
    <button class="btn btn-primary" type="submit">Submit my job post</button>
    <p class="status" role="status"></p>
  </form>
</div><aside><div class="sticky-rail"><div class="info-card"><strong>What happens next</strong><ul class="tips"><li>We review your post for basic quality</li><li>It goes live, usually within one business day</li><li>We email you the link</li><li>Need a change? Email <a href="mailto:${MAIL}">${MAIL}</a></li></ul></div></div></aside></section>
<script>(function(){var s=new URLSearchParams(location.search).get("session_id")||"";document.getElementById("job-session").value=s;document.getElementById(s?"job-paid":"job-unpaid").hidden=false;})();</script>`;
  write("jobs/post/setup/index.html", layout({ title: "Job Post Details | Carmel List", description: "Send your job details for your Carmel List job post.", urlPath, body, noindex: true })); EXTRA_KEEP.push("jobs/post/setup/index.html");
}

// ---------- About, contact, terms, privacy, 404 ----------
{
  const crumbs = [["Home", "/"], ["About", "/about/"]];
  const nPlaces = places.length;
  add("/about/", layout({ title: "About Carmel List | Independent Local Guide to Carmel, IN", description: "Who runs Carmel List, how we research our guides and directory, our editorial standards and how to reach us.", urlPath: "/about/",
    body: pageHead(crumbs, "About Carmel List", "An independent local guide to Carmel, Indiana.") + `<div class="wrap" style="padding:44px 0"><div class="prose prose-narrow">
    <p class="lede">Carmel List is an independent local guide to Carmel, Indiana, built for the people who live, work and visit here.</p>
    <p>Carmel has a walkable downtown built around the arts, from the galleries of the Arts &amp; Design District to the Palladium at Carmel City Center, plus the Monon Greenway, a busy events calendar and a long list of restaurants, shops and local services. We wanted one simple place that brings it all together: honest guides in plain English, an events calendar, a local job board and a directory of ${nPlaces} restaurants, shops, services and places to go across Carmel and its closest neighbors.</p>
    <h2>Who runs Carmel List</h2>
    <p>Carmel List is run by a small independent team led by Ben Siegel, who builds and operates a family of independent local guides, including <a href="https://wellingtonlist.com" rel="noopener">Wellington List</a>. The team researches the directory, writes the guides and keeps listings up to date. Carmel List is not owned by, or affiliated with, any business listed on the site.</p>
    <h2>What you'll find here</h2>
    <ul>
      <li><a href="/blog/">Local news and guides</a> on new openings, seasonal events and the best places to eat and play, added as we publish them.</li>
      <li>An <a href="/events/">events calendar</a> with dates, times, venues and prices for festivals, concerts, markets and holiday events.</li>
      <li>A <a href="/directory/">business directory</a> with addresses, hours, phone numbers and practical tips for <a href="/restaurants/">restaurants</a>, <a href="/things-to-do/">things to do</a> and <a href="/services/">local services</a>.</li>
    </ul>
    <h2>How we research</h2>
    <p>News stories and guides are based on official sources such as the City of Carmel, Hamilton County, Carmel Clay Schools and the State of Indiana, along with public records and local news reporting. We link to our sources at the end of every story. Directory details are checked against each business's own website or reliable public listings, and listing pages show when the details were last checked. We use software tools, including AI tools, to help gather and organize information and draft summaries, and we check facts against the sources before anything is published.</p>
    <h2>Our editorial standards</h2>
    <ul>
      <li><strong>Sourced facts.</strong> If we can't confirm a detail, we leave it out.</li>
      <li><strong>Both sides.</strong> When there's a local debate, we explain what supporters and critics say, using their own words where we can, and we don't take sides.</li>
      <li><strong>Corrections.</strong> When facts change or we get something wrong, we update the page and add a dated note to news stories. Send corrections to <a href="mailto:${MAIL}">${MAIL}</a></li>
      <li><strong>Independence.</strong> Basic listings are free. Advertising and sponsorships are clearly labeled, and advertisers never pay for coverage in our news stories or guides. A listing is not an endorsement.</li>
    </ul>
    <h2>Get in touch</h2><p>Have a news tip, an event or a correction? <a href="/contact/">Contact us</a>. Own a business? <a href="/add-your-business/">Add your listing</a> for free. Interested in reaching Carmel readers? See <a href="/advertise/">advertising options</a>.</p>
    <p>Carmel List is independent and is not affiliated with the City of Carmel.</p></div></div>`, jsonld: [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "AboutPage", name: "About Carmel List", url: SITE + "/about/" }] }), "0.4");
}
{
  const crumbs = [["Home", "/"], ["Contact", "/contact/"]];
  add("/contact/", layout({ title: "Contact Carmel List | News Tips, Listings and Corrections", description: "How to reach Carmel List with news tips, corrections, business listings, events and advertising questions.", urlPath: "/contact/",
    body: pageHead(crumbs, "Contact us", "News tips, corrections, listings and advertising.") + `<div class="wrap" style="padding:44px 0"><div class="prose prose-narrow">
    <p class="lede">The best way to reach Carmel List is by email at <a href="mailto:${MAIL}">${MAIL}</a></p>
    <p>We read every message and usually reply within a few business days.</p>
    <h2>News tips and corrections</h2><p>Know about something happening in Carmel, or spot a mistake in one of our stories or listings? Email us with the details and any links or documents that help us check it. We fix errors quickly and note corrections on news stories.</p>
    <h2>Business listings</h2><p>To add your business for free, see <a href="/add-your-business/">add your business</a>. To update or remove an existing listing, use the "Claim this listing" link at the bottom of your business's page, or email us with the page link and the change.</p>
    <h2 id="featured">Featured listings, job posts and guest articles</h2><p>Online checkout for paid options is opening soon. Until then, email us and we will set everything up for you: a Featured listing ($19 a month, or $49 once for lifetime), a Featured job post ($19 a month) or a guest article ($49). Tell us your business name, which option you want and the best way to reach you, and we will reply with next steps. <a href="mailto:${MAIL}?subject=${encodeURIComponent("Featured listing, job post or guest article")}">Email ${MAIL}</a></p>
    <h2>Events</h2><p>Festivals, fundraisers, concerts, classes and grand openings are welcome. See <a href="/submit-event/">submit an event</a> for what to include.</p>
    <h2>Advertising</h2><p>See our <a href="/advertise/">advertising options</a> or email us to ask about current rates.</p>
    <p>Carmel List is independent and is not affiliated with the City of Carmel. For city services, permits or emergencies, contact the <a href="https://www.carmel.in.gov" rel="noopener">City of Carmel</a> directly, or call 911 in an emergency.</p></div></div>`, jsonld: [crumbsLD(crumbs), { "@context": "https://schema.org", "@type": "ContactPage", name: "Contact Carmel List", url: SITE + "/contact/" }] }), "0.4");
}
// ---------- Photo credits: attribution for the real-place photos in src/photos (data: src/data/photo-credits.json) ----------
{
  const credits = fs.existsSync(path.join(SRC, "data/photo-credits.json")) ? json("data/photo-credits.json").filter(c => photo(c.file)) : [];
  const crumbs = [["Home", "/"], ["Photo credits", "/photo-credits/"]];
  add("/photo-credits/", layout({ title: "Photo Credits | Carmel List", description: "Credits and licenses for the photos of Carmel, Indiana places used on CarmelList.com.", urlPath: "/photo-credits/",
    body: pageHead(crumbs, "Photo credits", "The photographers behind the photos of local places on Carmel List.") + `<div class="wrap" style="padding-top:44px;padding-bottom:44px"><div class="prose prose-narrow">
    <p>The photos of local places in our page headers and area tiles come from Wikimedia Commons and are used under the free licenses listed below. Thank you to the photographers who shared them.</p>
    <p><strong>Changes we made:</strong> every photo was cropped, blurred and tinted to fit the site design. Where a photo is licensed under a Creative Commons ShareAlike license (CC BY-SA), our adapted version is available under that same license.</p>
    <p>The other area images on this site are illustrations made with AI to suggest the feel of each area. They are not photographs of the places.</p>
    <ul class="credit-list">${credits.map(c => `<li><strong>${esc(c.place)}</strong><span>&ldquo;<a href="${c.sourceUrl}" rel="noopener">${esc(c.title)}</a>&rdquo; by ${esc(c.author)}, ${c.licenseUrl ? `<a href="${c.licenseUrl}" rel="license noopener">${esc(c.license)}</a>` : esc(c.license)}, via Wikimedia Commons.</span><span class="credit-used">Used on: ${esc(c.usedOn)}.</span></li>`).join("")}</ul>
    <p>Photos on individual business pages are supplied by the businesses themselves. If you took one of the photos above and would like the credit changed, email <a href="mailto:${MAIL}">${MAIL}</a></p></div></div>`, jsonld: [crumbsLD(crumbs)] }), "0.2");
}
{
  const crumbs = [["Home", "/"], ["Terms of use", "/terms/"]];
  add("/terms/", layout({ title: "Terms of Use | Carmel List", description: "The terms that apply to using CarmelList.com.", urlPath: "/terms/",
    body: pageHead(crumbs, "Terms of use", "") + `<div class="wrap" style="padding:44px 0"><div class="prose prose-narrow">
    <p>Last updated ${fmtDate(BUILD_DATE)}. These terms apply to your use of CarmelList.com ("Carmel List," "we," "us"). By using the site, you agree to them. If you don't agree, please don't use the site.</p>
    <h2>Information on the site</h2><p>Carmel List publishes local news, guides, events and a business directory for general information only. We work to keep it accurate and link to our sources, but details such as business hours, phone numbers, prices, event dates and government decisions can change. Please confirm important details with the business, organizer or agency before relying on them. Nothing on the site is legal, financial, medical or professional advice.</p>
    <h2>Business listings</h2><p>Listings are based on information from businesses, their websites and public sources. A listing is not an endorsement. Business owners can ask us to correct or remove a listing at any time by emailing <a href="mailto:${MAIL}">${MAIL}</a></p>
    <h2>Your submissions</h2><p>When you send us a business, event, tip or other content, you confirm that the information is accurate and that you have the right to share it, and you give us permission to edit and publish it on the site and related channels. We may decline or remove any submission.</p>
    <h2>Advertising and links</h2><p>Advertisements and sponsorships are labeled. The site links to other websites, including listed businesses and our sources. We don't control those sites and aren't responsible for their content, products or privacy practices.</p>
    <h2>Use of our content</h2><p>The text, design and original images on Carmel List belong to us unless noted otherwise. You're welcome to share links to our pages and quote short excerpts with credit and a link. Please don't copy whole articles or scrape the directory without permission.</p>
    <h2>Acceptable use</h2><p>Don't use the site or our email to send spam, false information, or anything unlawful or harmful, and don't try to interfere with how the site works.</p>
    <h2>No warranty and limitation of liability</h2><p>The site is provided "as is," without warranties of any kind. To the fullest extent allowed by law, Carmel List is not liable for any loss or damage arising from your use of the site or reliance on its content.</p>
    <h2>Changes and governing law</h2><p>We may update these terms from time to time, and the date at the top shows the latest version. These terms are governed by the laws of the United States and of the state where the publisher is organized.</p>
    <h2>Contact</h2><p>Questions about these terms? Email <a href="mailto:${MAIL}">${MAIL}</a> See also our <a href="/privacy/">privacy policy</a>.</p></div></div>`, jsonld: [crumbsLD(crumbs)] }), "0.2");
}
{
  const crumbs = [["Home", "/"], ["Privacy", "/privacy/"]];
  add("/privacy/", layout({ title: "Privacy Policy | Carmel List", description: "How Carmel List handles information you send us, analytics, cookies and advertising.", urlPath: "/privacy/",
    body: pageHead(crumbs, "Privacy policy", "") + `<div class="wrap" style="padding:44px 0"><div class="prose prose-narrow">
    <p>Last updated ${fmtDate(BUILD_DATE)}. This policy explains what information CarmelList.com ("Carmel List," "we") collects, how we use it, and your choices. Carmel List is an independent local publication and is not affiliated with the City of Carmel.</p>
    <h2>Information you give us</h2><p>When you email us or fill out a form, for example to add a business, submit an event or ask about advertising, we receive what you send: for example your name, email address, phone number, business or event details, and any message. We use it to review and publish your listing or event, respond to you, and run the site.</p>
    <h2>How submissions are processed</h2><p>Emails are kept privately. To keep the directory accurate and free of spam, business and event submissions may be reviewed with the help of an AI service (Anthropic's Claude), which may check publicly available information on the web. A person may also review any submission. Only approved business and event details are published.</p>
    <h2>What we publish</h2><p>Business and event details you send for publication (such as name, address, phone, website and description) may appear on the site and in search engines. We never publish the email address you contact us from.</p>
    <h2>Analytics and cookies</h2><p>We may use Google Analytics to understand how visitors use the site, such as which pages are viewed, how long visits last, the general location (city or region) and the type of device and browser. Google Analytics uses cookies and similar technologies, and Google may process this data under its own privacy policy. We do not use this data to identify you personally. You can block cookies in your browser settings or use the <a href="https://tools.google.com/dlpage/gaoptout" rel="noopener nofollow">Google Analytics opt-out browser add-on</a>. We do not sell your personal information.</p>
    <h2>Advertising</h2><p>Sponsored placements and Featured listings on the site are sold directly to local businesses and are labeled. We do not sell your personal information to advertisers. If we add third-party advertising services in the future, we will update this policy to explain how they use cookies and what choices you have.</p>
    <h2>Sponsors and links</h2><p>Any paid sponsorships on the site are labeled. This site links to other websites, including businesses we list. We are not responsible for the privacy practices of other sites.</p>
    <h2>How long we keep information</h2><p>We keep submissions as long as needed to operate the directory and respond to you. You can ask us to update or delete a listing or your submission at any time.</p>
    <h2>Children</h2><p>This site is intended for a general audience and is not directed to children under 13. We do not knowingly collect personal information from children.</p>
    <h2>Your choices and contact</h2><p>To correct or remove a listing, or to ask about the information we hold about you, email <a href="mailto:${MAIL}">${MAIL}</a> We may update this policy from time to time, and the date at the top shows the latest version.</p></div></div>`, jsonld: [crumbsLD(crumbs)] }), "0.2");
}
write("404.html", layout({ title: "Page not found | Carmel List", description: "This page could not be found.", urlPath: "/404.html", noindex: true,
  body: pageHead([["Home", "/"], ["Not found", "/404.html"]], "We couldn't find that page", "Try the directory, the latest news, or head back home.") + `<div class="wrap" style="padding:44px 0;display:flex;gap:12px;flex-wrap:wrap"><a class="btn btn-primary" href="/">Home</a><a class="btn btn-ghost" href="/directory/">Directory</a><a class="btn btn-ghost" href="/blog/">News</a></div>` }));

// ---------- Assets, sitemap, robots, feed ----------
fs.mkdirSync(path.join(OUT, "assets"), { recursive: true });
fs.writeFileSync(path.join(OUT, "assets/site.css"), read("assets/base.css") + read("assets/extra.css") + ENRICH_CSS +"\n.foot-h{font-size:14px;color:#fff;margin:0 0 14px;font-weight:600;font-family:var(--sans)}\n.h4{font-family:var(--serif);font-weight:500;font-size:22px;margin:2px 0 0;line-height:1.2}\n");
for (const f of ["main.js", "config.js"]) fs.copyFileSync(path.join(SRC, "assets", f), path.join(OUT, "assets", f));
for (const f of fs.readdirSync(path.join(SRC, "static"))) fs.copyFileSync(path.join(SRC, "static", f), path.join(OUT, f.startsWith("asset-") ? "assets/" + f.slice(6) : f));

if (fs.existsSync(path.join(SRC, "events"))) { fs.mkdirSync(path.join(OUT, "assets/events"), { recursive: true }); for (const f of fs.readdirSync(path.join(SRC, "events"))) fs.copyFileSync(path.join(SRC, "events", f), path.join(OUT, "assets/events", f)); }
if (fs.existsSync(path.join(SRC, "premium"))) { fs.mkdirSync(path.join(OUT, "assets/premium"), { recursive: true }); for (const f of fs.readdirSync(path.join(SRC, "premium"))) fs.copyFileSync(path.join(SRC, "premium", f), path.join(OUT, "assets/premium", f)); }
if (fs.existsSync(path.join(SRC, "types"))) { fs.mkdirSync(path.join(OUT, "assets/types"), { recursive: true }); for (const f of fs.readdirSync(path.join(SRC, "types"))) fs.copyFileSync(path.join(SRC, "types", f), path.join(OUT, "assets/types", f)); }
if (fs.existsSync(path.join(SRC, "photos"))) { fs.mkdirSync(path.join(OUT, "assets/photos"), { recursive: true }); for (const f of fs.readdirSync(path.join(SRC, "photos"))) fs.copyFileSync(path.join(SRC, "photos", f), path.join(OUT, "assets/photos", f)); }
if (fs.existsSync(path.join(SRC, "covers"))) { fs.mkdirSync(path.join(OUT, "assets/covers"), { recursive: true }); for (const f of fs.readdirSync(path.join(SRC, "covers"))) fs.copyFileSync(path.join(SRC, "covers", f), path.join(OUT, "assets/covers", f)); }
// Remove pages left over from earlier builds (e.g. listings for businesses that closed) so they 404 instead of lingering.
{
  const keep = new Set([...pages.map(([u]) => u === "/" ? "index.html" : u.replace(/^\//, "") + "index.html"), ...EXTRA_KEEP]);
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, e.name); if (e.isDirectory()) { if (e.name !== "assets") walk(full); } else if (e.name === "index.html") { const rel = path.relative(OUT, full).split(path.sep).join("/"); if (!keep.has(rel)) { fs.rmSync(full); try { fs.rmdirSync(dir); } catch (err) {} console.log("Pruned stale page /" + rel.replace(/index\.html$/, "")); } } } };
  walk(OUT);
}
write("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(([u, m, pr]) => `  <url><loc>${SITE}${u}</loc><lastmod>${m}</lastmod><priority>${pr}</priority></url>`).join("\n")}
</urlset>
`);
write("robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
write("feed.xml", `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Carmel List</title><link>${SITE}/</link><description>Local news and guides for Carmel, Indiana</description>
${posts.map(p => `<item><title>${esc(p.title)}</title><link>${SITE}/blog/${p.slug}/</link><guid>${SITE}/blog/${p.slug}/</guid><pubDate>${new Date(p.published + "T12:00:00Z").toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`).join("\n")}
</channel></rss>
`);
write("CNAME", "carmellist.com\n");
write(".nojekyll", "");
// Search suggestions for the header search box: [title, url, label, extra keywords]
{
  const idx = [];
  CATS.forEach(c => { const n = places.filter(p => p.cat === c.id).length; if (n) idx.push([c.label, `/directory/?cat=${c.id}`, `Category \u00b7 ${n} places`, c.blurb || ""]); });
  idx.push(["Arts & Design District guide", "/arts-and-design-district/", "District guide", "main street galleries shops restaurants old town"], ["Carmel City Center guide", "/carmel-city-center/", "District guide", "palladium shops restaurants carter green"], ["Events calendar", "/events/", "Events", "this weekend things to do"], ["Restaurants", "/restaurants/", "Guide", "food eat dining"], ["Things to do", "/things-to-do/", "Guide", "fun activities"]);
  Object.keys(AREA_COUNTS).filter(n => AREA_COUNTS[n] >= 3).forEach(n => idx.push([n, `/areas/${slugify(n)}/`, `Area \u00b7 ${AREA_COUNTS[n]} places`, ""]));
  SERVICE_PAGES.forEach(sp => { if (fs.existsSync(path.join(OUT, "services", sp.slug, "index.html"))) idx.push([sp.noun, `/services/${sp.slug}/`, "Local services", sp.blurb || ""]); });
  events.forEach(e => idx.push([e.title, `/events/#${e.slug}`, "Event \u00b7 " + new Date(e.start + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }), e.venue || ""]));
  [...posts].sort((x, y) => y.published.localeCompare(x.published)).forEach(p => idx.push([p.h1, `/blog/${p.slug}/`, "Guide", p.category || ""]));
  if (typeof allJobs !== "undefined" && allJobs.length) { idx.push(["Jobs in Carmel", "/jobs/", `Jobs \u00b7 ${allJobs.length} openings`, "jobs hiring careers work employment"]); JOB_CITIES.forEach(c => { if (allJobs.some(j => j.city === c)) idx.push([`Jobs in ${c}`, `/jobs/${slugify(c)}/`, "Jobs", "hiring careers"]); }); }
  places.forEach(p => idx.push([p.name, `/places/${p.slug}/`, [p.type, areaName(p.area)].filter(Boolean).join(" \u00b7 "), ""]));
  write("assets/search.json", JSON.stringify(idx));
}
{ const missing = posts.filter(p => !fs.existsSync(path.join(SRC, "covers", p.slug + ".jpg"))).map(p => p.slug); if (missing.length) console.warn("WARNING: posts missing a cover image (src/covers/<slug>.jpg): " + missing.join(", ")); }
console.log(`Built ${pages.length} pages, ${places.length} places, ${events.length} events, ${posts.length} posts.`);
