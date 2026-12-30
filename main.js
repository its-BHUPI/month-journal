/* Month Journal - draws a two-page month spread inside a ```month-journal``` block.
   The block holds the set-up (focus, habits, graphs). The entries are in the plain table below it,
   so the note can be read and edited without this plugin. */
const { Plugin, PluginSettingTab, FileView, WorkspaceLeaf, MarkdownRenderChild, Modal, Setting, Notice, setIcon, moment, parseYaml, stringifyYaml, normalizePath } = require("obsidian");

const VIEW = "month-journal";
const FOLDER = "Journal", DAYS = "Journal/Days";
const MOMENT = "Memorable moment";
const INKS = ["red", "blue", "green", "black"];
const START = {
  focus: "Read 30 pages",
  habits: ["Exercise", "Drink enough water", "Talk to someone new"],
  avoid: ["Doom scrolling"],
  graphs: [{ name: "Pages read", min: 0, max: 60 }, { name: "Mood", min: 1, max: 5 }, { name: "Stress", min: 1, max: 5 }],
  next: "",
};
const QUESTIONS = [
  "What am I avoiding, and why?", "What would I do today if nobody was watching?", "Which part of today would I live again?",
  "What did I say yes to that should have been a no?", "Who did I make feel better today?", "What am I pretending not to know?",
  "What would make tomorrow a good day?", "What have I been putting off that takes ten minutes?", "When did I feel most like myself?",
  "What worried me a month ago that no longer matters?", "What do I want more of?", "What do I want less of?",
  "What did I learn from someone else today?", "If this week repeated for a year, where would I end up?",
];

// ---------- the note ----------
const clean = s => String(s ?? "").replace(/\s*\n\s*/g, " ").trim();
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
const cells = line => line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1").replace(/\\\|/g, "\uE000").split("|").map(c => c.trim().replace(/\uE000/g, "|"));
const row = list => "| " + list.map(c => clean(c).replace(/\|/g, "\\|")).join(" | ") + " |";

const findTable = lines => {
  const at = lines.findIndex(l => /^\s*\|\s*Day\s*\|/i.test(l));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
  return { at, end };
};
const readTable = text => {
  const lines = text.split("\n"), t = findTable(lines), days = new Map();
  if (!t) return { head: ["Day", MOMENT], days };
  const head = cells(lines[t.at]);
  for (const l of lines.slice(t.at + 2, t.end)) {
    const c = cells(l), day = parseInt(c[0], 10);
    if (day) days.set(day, new Map(head.map((h, i) => [h.toLowerCase(), c[i] || ""])));
  }
  return { head, days };
};
// change one cell and leave every other line of the note as it is
const writeCell = (text, day, name, value) => {
  const lines = text.split("\n");
  let t = findTable(lines);
  if (!t) {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push("", row(["Day", MOMENT]), "| --- | --- |", "");
    t = findTable(lines);
  }
  const head = cells(lines[t.at]);
  let col = head.findIndex(h => same(h, name));
  if (col < 0) {
    col = head.push(clean(name)) - 1;
    lines[t.at] = row(head);
    lines[t.at + 1] = row(head.map(() => "---"));
  }
  let at = -1, before = t.end;
  for (let i = t.at + 2; i < t.end; i++) {
    const d = parseInt(cells(lines[i])[0], 10);
    if (d === day) { at = i; break; }
    if (d > day) { before = i; break; }
  }
  const c = at < 0 ? [String(day)] : cells(lines[at]);
  while (c.length < head.length) c.push("");
  c[col] = clean(value);
  lines.splice(at < 0 ? before : at, at < 0 ? 0 : 1, row(c));
  return lines.join("\n");
};
const renameColumns = (text, pairs) => {
  const lines = text.split("\n"), t = findTable(lines);
  if (!t || !pairs.length) return text;
  lines[t.at] = row(cells(lines[t.at]).map(h => (pairs.find(p => same(p[0], h)) || [h, h])[1]));
  return lines.join("\n");
};
const BLOCK = /```month-journal[ \t]*\n([\s\S]*?)```/;
const list = v => (Array.isArray(v) ? v : v ? [v] : []).map(clean).filter(Boolean);
const num = (v, or) => (v === "" || v == null || !isFinite(Number(v)) ? or : Number(v));
const readSetup = src => {
  const c = parseYaml(src) || {};
  const m = moment(String(c.month ?? ""), "YYYY-MM", true);
  if (!m.isValid()) throw new Error("the month line should look like  month: 2027-01");
  return {
    month: m.format("YYYY-MM"), focus: clean(c.focus), habits: list(c.habits), avoid: list(c.avoid), next: clean(c.next),
    graphs: (Array.isArray(c.graphs) ? c.graphs : []).filter(g => g && clean(g.name)).map(g => {
      const min = num(g.min, 0), max = num(g.max, 5);
      return { name: clean(g.name), min, max: max > min ? max : min + 1 };
    }),
  };
};
const block = s => "```month-journal\n" + stringifyYaml(s).trimEnd() + "\n```";
const monthPath = ym => normalizePath(`${FOLDER}/${ym} ${moment(ym, "YYYY-MM").format("MMMM")}.md`);
const monthNote = s => `---\ncssclasses:\n  - month-journal-page\n---\n${block(s)}\n\n${row(["Day", MOMENT])}\n| --- | --- |\n`;

// ---------- the spread ----------
class Spread extends MarkdownRenderChild {
  constructor(el, plugin, src, path) { super(el); this.plugin = plugin; this.app = plugin.app; this.src = src; this.path = path; }

  async onload() {
    this.containerEl.addClass("mj-block");
    try { this.set = readSetup(this.src); }
    catch (e) { this.containerEl.createEl("p", { cls: "mj-error", text: "This journal page could not be read: " + e.message }); return; }
    this.first = moment(this.set.month, "YYYY-MM");
    this.table = { days: new Map() };
    this.registerEvent(this.app.vault.on("modify", f => { if (f.path === this.path) this.refresh(); }));
    for (const ev of ["create", "delete", "rename"]) this.registerEvent(this.app.vault.on(ev, f => { if (f.path.startsWith(FOLDER)) this.refresh(true); }));
    this.registerDomEvent(this.containerEl, "focusout", () => window.setTimeout(() => { if (this.late) this.refresh(true); }, 250));
    this.shownOn = moment().format("YYYY-MM-DD");
    this.registerInterval(window.setInterval(() => {
      const now = moment().format("YYYY-MM-DD");
      if (now !== this.shownOn) { this.shownOn = now; this.day = null; this.refresh(true); if (this.drawn && !this.late) this.draw(); }
    }, 30000));
    await this.refresh(true);
  }

  get file() { return this.app.vault.getFileByPath(this.path); }
  get lastDay() {                                     // the last day that can be filled in; 0 = the month has not begun
    const now = moment();
    return now.isBefore(this.first) ? 0 : now.isSame(this.first, "month") ? now.date() : this.first.daysInMonth();
  }
  get marks() {
    return [...(this.set.focus ? [{ name: this.set.focus, kind: "focus" }] : []),
      ...this.set.habits.map(name => ({ name, kind: "do" })), ...this.set.avoid.map(name => ({ name, kind: "avoid" }))];
  }
  val(day, name) { return this.table.days.get(day)?.get(name.toLowerCase()) || ""; }
  dayPath(day) { return normalizePath(`${DAYS}/${this.first.clone().date(day).format("YYYYMMDD")} Journal.md`); }

  async refresh(force) {
    if (!this.file) return;
    const text = await this.app.vault.read(this.file);
    if (!force && text === this.text) return;
    const typing = /^(INPUT|TEXTAREA)$/.test(this.containerEl.ownerDocument.activeElement?.tagName) && this.containerEl.contains(this.containerEl.ownerDocument.activeElement);
    if (typing && this.drawn) { this.late = true; return; }         // never redraw under someone who is typing
    this.late = false; this.text = text; this.table = readTable(text);
    const src = (text.match(BLOCK) || [])[1] ?? this.src;
    if (this.drawn && src === this.src) { this.paint(); return; }
    if (src !== this.src) { try { this.set = readSetup(src); this.src = src; } catch (e) { console.warn("Month Journal: set-up not readable yet", e); } }
    this.draw();
  }

  async save(day, name, value) {
    if (!this.table.days.has(day)) this.table.days.set(day, new Map());
    this.table.days.get(day).set(name.toLowerCase(), clean(value));
    try { await this.app.vault.process(this.file, t => (this.text = writeCell(t, day, name, value))); }
    catch (e) { console.error("Month Journal", e); new Notice("This was not saved: " + e.message, 9000); }
  }

  // what is on the page already stays there; only values, dots and the day box change, so nothing moves
  paint() {
    const root = this.containerEl, last = this.lastDay, doc = root.ownerDocument;
    if (last !== this.drawn.last) { this.draw(); return; }
    if (last) {
      const key = doc.activeElement?.closest?.(".mj-card [data-k]")?.getAttribute("data-k"), card = createDiv("mj-card");
      this.card(card); this.drawn.card.replaceWith(card); this.drawn.card = card;
      if (key) [...card.querySelectorAll("[data-k]")].find(n => n.dataset.k === key)?.focus({ preventScroll: true });
    }
    for (const { el, day } of this.drawn.rows) {
      el.toggleClass("is-day", day === this.day);
      const page = !!this.app.vault.getFileByPath(this.dayPath(day));
      el.querySelector(".mj-no").toggleClass("has-page", page);
      const line = el.querySelector(".mj-line"), text = this.val(day, MOMENT);
      if (line && line !== doc.activeElement && line.value !== text) line.value = text;
    }
    for (const { el, day, name } of this.drawn.marks) {
      const done = !!this.val(day, name);
      if (el.getAttribute("aria-pressed") === String(done)) continue;
      el.setAttribute("aria-pressed", String(done)); el.firstChild.textContent = done ? "×" : "";
    }
    this.figures();
  }
  figures() {
    const n = this.first.daysInMonth(), { lanes, foot } = this.drawn;
    this.set.graphs.forEach((g, i) => { const old = lanes[i].firstChild; this.lane(lanes[i], g, n); old?.remove(); });
    const fresh = createDiv(); this.foot(fresh, n); foot.replaceChildren(...fresh.childNodes);
  }

  draw() {
    this.drawn = { last: this.lastDay, rows: [], marks: [], lanes: [] };
    const root = this.containerEl, last = this.lastDay;
    const key = root.ownerDocument.activeElement?.closest?.("[data-k]")?.getAttribute("data-k");
    if (!this.day || this.day > last) {
      // the moment is often written the morning after
      const early = moment().hour() < 12 && this.first.isSame(moment(), "month") && last > 1 && !this.val(last - 1, MOMENT);
      this.day = early ? last - 1 : last;
    }
    root.empty();
    const el = root.createDiv("mj");
    el.setCssProps({ "--marks": String(this.marks.length), "--graphs": String(this.set.graphs.length) });
    this.bar(el);
    if (last) this.card(this.drawn.card = el.createDiv("mj-card"));
    else el.createDiv({ cls: "mj-card mj-soon", text: `${this.first.format("MMMM")} has not started yet. You can set up its focus and habits now.` });
    const spread = el.createDiv("mj-spread");
    this.left(spread.createDiv("mj-page mj-left"), last);
    this.right(spread.createDiv("mj-page mj-right"), last);
    if (key) [...root.querySelectorAll("[data-k]")].find(n => n.getAttribute("data-k") === key)?.focus({ preventScroll: true });
  }

  button(parent, cls, text, icon, fn, label) {
    const b = parent.createEl("button", { cls, attr: { type: "button" } });
    if (icon) setIcon(b.createSpan("mj-ic"), icon);
    if (text) b.createSpan({ text });
    if (label) b.createSpan({ cls: "mj-hear", text: label });      // for screen readers; aria-label would pop up over the page
    b.addEventListener("click", fn);
    return b;
  }

  // names a field for screen readers without a pop-up
  name(field, text) {
    const id = "mj-" + (Spread.ids = (Spread.ids || 0) + 1);
    field.insertAdjacentElement("afterend", createSpan({ cls: "mj-hear", text, attr: { id } }));
    field.setAttribute("aria-labelledby", id);
  }

  bar(el) {
    const bar = el.createDiv("mj-bar");
    const go = n => {
      const m = this.first.clone().add(n, "month"), ym = m.format("YYYY-MM"), there = this.app.vault.getFileByPath(monthPath(ym));
      if (!there && n < 0) return;
      this.button(bar, "mj-btn", there ? m.format("MMMM") : `Start ${m.format("MMMM")}`, n < 0 ? "chevron-left" : there ? "chevron-right" : "plus", () => this.plugin.openMonth(ym));
    };
    go(-1); go(1);
    bar.createDiv("mj-gap");
    this.button(bar, "mj-btn", "Change habits", "pencil", () => new SetupModal(this).open());
  }

  // the day being filled in: big enough for a thumb
  card(card) {
    const day = this.day, d = this.first.clone().date(day), last = this.lastDay;
    const top = card.createDiv("mj-card-top");
    const back = this.button(top, "mj-step", "", "chevron-left", () => { this.day--; this.paint(); }, "Day before");
    back.disabled = day <= 1; back.dataset.k = "back";
    const ago = moment().startOf("day").diff(d, "days");
    top.createDiv({ cls: "mj-date", text: (ago === 0 ? "Today, " : ago === 1 ? "Yesterday, " : "") + d.format("dddd D MMMM") });
    const on = this.button(top, "mj-step", "", "chevron-right", () => { this.day++; this.paint(); }, "Day after");
    on.disabled = day >= last; on.dataset.k = "on";
    top.createDiv("mj-gap");
    const page = this.app.vault.getFileByPath(this.dayPath(day));
    this.button(top, "mj-btn", page ? "Open the day's page" : "Write a page about it", "book-open", () => this.openDay(day));

    const say = card.createEl("textarea", { cls: "mj-say", attr: { rows: "2", placeholder: "One moment worth remembering" } });
    this.name(say, MOMENT);
    say.value = this.val(day, MOMENT); say.dataset.k = "say";
    say.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); say.blur(); } });
    say.addEventListener("change", () => this.setMoment(day, say.value));

    const marks = card.createDiv("mj-ticks");
    for (const m of this.marks) {
      const done = !!this.val(day, m.name);
      const b = this.button(marks, `mj-tick is-${m.kind}` + (done ? " is-on" : ""), m.name, "", () => this.toggle(day, m.name));
      b.prepend(createSpan({ cls: "mj-box", text: done ? "×" : "" }));
      b.setAttribute("aria-pressed", String(done)); b.dataset.k = "t:" + m.name;
    }
    const rows = card.createDiv("mj-scales");
    this.set.graphs.forEach((g, i) => {
      const r = rows.createDiv(`mj-scale ink-${INKS[i % 4]}`), now = this.val(day, g.name);
      r.createSpan({ cls: "mj-scale-name", text: g.name });
      if (g.max - g.min <= 10 && Number.isInteger(g.min) && Number.isInteger(g.max)) {
        const dots = r.createDiv("mj-dots");
        for (let v = g.min; v <= g.max; v++) {
          const b = this.button(dots, "mj-dot" + (now !== "" && Number(now) === v ? " is-on" : ""), String(v), "", async () => {
            const was = this.val(day, g.name), saved = this.save(day, g.name, was !== "" && Number(was) === v ? "" : v);
            this.paint(); await saved;
          }, `${g.name} ${v}`);
          b.dataset.k = `g:${g.name}:${v}`;
        }
      } else {
        const inp = r.createEl("input", { cls: "mj-num", attr: { type: "number", inputmode: "decimal", step: "any", placeholder: `${g.min} to ${g.max}` } });
        this.name(inp, g.name);
        inp.value = now; inp.dataset.k = "g:" + g.name;
        inp.addEventListener("keydown", e => { if (e.key === "Enter") inp.blur(); });
        inp.addEventListener("change", () => { this.save(day, g.name, inp.value); this.figures(); });
      }
    });
  }

  async toggle(day, name) {
    const saved = this.save(day, name, this.val(day, name) ? "" : "x");
    this.paint(); await saved;
  }
  // shown in two places; both are updated by hand, because a redraw here would swallow the next click
  setMoment(day, text) {
    text = clean(text);
    const line = this.containerEl.querySelector(`[data-k="m:${day}"]`), say = this.containerEl.querySelector('[data-k="say"]');
    if (line) line.value = text;
    if (say && this.day === day) say.value = text;
    this.save(day, MOMENT, text);
  }

  left(page, last) {
    const head = page.createDiv("mj-head");
    const t = head.createDiv("mj-title");
    t.createSpan({ text: this.first.format("MMMM") }); t.createSpan({ text: this.first.format("YYYY") });
    if (this.set.focus) { const f = head.createDiv("mj-focus"); f.createEl("small", { text: "This month" }); f.createSpan({ text: this.set.focus }); }
    head.createDiv({ cls: "mj-sub", text: "Memorable moments" });
    const rows = page.createDiv("mj-rows");
    for (let d = 1; d <= this.first.daysInMonth(); d++) {
      const r = rows.createDiv("mj-row" + (d === this.day ? " is-day" : "") + (d > last ? " is-later" : ""));
      this.drawn.rows.push({ el: r, day: d });
      this.dayNo(r, d, last);
      const i = r.createEl("input", { cls: "mj-line", attr: { type: "text" } });
      this.name(i, `${MOMENT}, day ${d}`);
      i.value = this.val(d, MOMENT); i.disabled = d > last; i.dataset.k = "m:" + d;
      i.addEventListener("keydown", e => { if (e.key === "Enter" && !e.isComposing) i.blur(); });
      i.addEventListener("change", () => this.setMoment(d, i.value));
    }
    const nx = page.createDiv("mj-next");
    nx.createSpan({ text: "Next month:" });
    const i = nx.createEl("input", { cls: "mj-line", attr: { type: "text", placeholder: "what to focus on" } });
    this.name(i, "Idea for next month");
    i.value = this.set.next; i.dataset.k = "next";
    i.addEventListener("change", () => this.plugin.saveSetup(this.file, { ...this.set, next: clean(i.value) }, []));
  }

  dayNo(r, d, last) {
    const page = this.app.vault.getFileByPath(this.dayPath(d));
    const b = this.button(r, "mj-no" + (page ? " has-page" : ""), String(d), "", () => { this.day = d; this.paint(); }, `Fill in day ${d}` + (page ? " (has a page)" : ""));
    b.disabled = d > last; b.dataset.k = "no:" + d;
  }

  right(page, last) {
    const n = this.first.daysInMonth(), head = page.createDiv("mj-head mj-cols"), marks = this.marks;
    head.createDiv("mj-corner");
    for (const m of marks) head.createDiv({ cls: `mj-col is-${m.kind}` }).createSpan({ text: m.name });
    this.set.graphs.forEach((g, i) => {
      const h = head.createDiv(`mj-lane-head ink-${INKS[i % 4]}`);
      h.createSpan({ cls: "mj-lane-name", text: g.name });
      const s = h.createDiv("mj-ends"); s.createSpan({ text: String(g.min) }); s.createSpan({ text: String(g.max) });
    });
    const body = page.createDiv("mj-body"), rows = body.createDiv("mj-rows");
    for (let d = 1; d <= n; d++) {
      const r = rows.createDiv("mj-row mj-cols" + (d === this.day ? " is-day" : "") + (d > last ? " is-later" : ""));
      this.drawn.rows.push({ el: r, day: d });
      this.dayNo(r, d, last);
      for (const m of marks) {
        const done = !!this.val(d, m.name);
        const b = this.button(r, `mj-x is-${m.kind}`, "", "", () => { this.day = d; this.toggle(d, m.name); }, `${m.name}, day ${d}`);
        b.prepend(createSpan({ text: done ? "×" : "" })); this.drawn.marks.push({ el: b, day: d, name: m.name });
        b.setAttribute("aria-pressed", String(done)); b.disabled = d > last; b.dataset.k = `x:${d}:${m.name}`;
      }
    }
    const lanes = body.createDiv("mj-lanes mj-cols");
    this.set.graphs.forEach((g, i) => this.lane(this.drawn.lanes[i] = lanes.createDiv(`mj-lane ink-${INKS[i % 4]}`), g, n));
    this.foot(this.drawn.foot = page.createDiv("mj-foot mj-cols"), n);
  }

  foot(foot, n) {
    foot.createDiv("mj-corner");
    for (const m of this.marks) {
      let c = 0; for (let d = 1; d <= n; d++) if (this.val(d, m.name)) c++;
      foot.createDiv({ cls: `mj-sum is-${m.kind}`, text: String(c) });
    }
    for (const g of this.set.graphs) {
      const v = []; for (let d = 1; d <= n; d++) if (this.val(d, g.name) !== "") v.push(Number(this.val(d, g.name)));
      const ok = v.filter(isFinite);
      foot.createDiv({ cls: "mj-avg", text: ok.length ? "avg " + Math.round(ok.reduce((a, b) => a + b, 0) / ok.length * 10) / 10 : "" });
    }
  }

  // days run down the page, like the crosses beside them
  lane(el, g, n) {
    const NS = "http://www.w3.org/2000/svg", svg = el.ownerDocument.createElementNS(NS, "svg"), H = 28;
    svg.setAttribute("height", n * H); svg.setAttribute("width", "100%"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", g.name + " by day");
    const add = (tag, at, text) => { const e = el.ownerDocument.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; svg.appendChild(e); };
    const x = v => 10 + 80 * Math.min(1, Math.max(0, (v - g.min) / (g.max - g.min)));
    let was = null;
    for (let d = 1; d <= n; d++) {
      const raw = this.val(d, g.name), v = raw === "" ? NaN : Number(raw);
      if (!isFinite(v)) { was = null; continue; }
      const p = { x: x(v), y: (d - .5) * H };
      if (was) add("line", { x1: was.x + "%", y1: was.y, x2: p.x + "%", y2: p.y });
      add("circle", { cx: p.x + "%", cy: p.y, r: 3 });
      if (v > g.max || v < g.min) add("text", { x: p.x + "%", y: p.y + 4, dx: v > g.max ? -8 : 8, "text-anchor": v > g.max ? "end" : "start" }, String(v));      // off the scale: write the number beside the dot
      was = p;
    }
    el.appendChild(svg);
  }

  async openDay(day) {
    const path = this.dayPath(day), d = this.first.clone().date(day);
    let f = this.app.vault.getFileByPath(path);
    if (!f) {
      await this.plugin.folder(DAYS);
      f = await this.app.vault.create(path, `# ${d.format("dddd, D MMMM YYYY")}\n\nBack to [[${this.file.basename}|${this.first.format("MMMM")}]]\n\n## ${QUESTIONS[(d.dayOfYear() + d.year()) % QUESTIONS.length]}\n\n\n## A great moment\n\n\n## A low moment\n\n\n## Grateful for\n\n`);
    }
    await this.app.workspace.getLeaf(true).openFile(f, { state: { mode: "source" } });
  }
}

// ---------- choosing the habits ----------
class SetupModal extends Modal {
  constructor(spread) {
    super(spread.app); this.spread = spread;
    const s = spread.set;
    this.focus = { name: s.focus, was: s.focus };
    this.marks = [...s.habits.map(n => ({ name: n, was: n, kind: "do" })), ...s.avoid.map(n => ({ name: n, was: n, kind: "avoid" }))];
    this.graphs = s.graphs.map(g => ({ ...g, was: g.name }));
  }
  onOpen() { this.modalEl.addClass("mj-modal"); this.titleEl.setText(`Set up ${this.spread.first.format("MMMM YYYY")}`); this.show(); }
  onClose() { this.contentEl.empty(); }
  show() {
    const el = this.contentEl; el.empty();
    new Setting(el).setName("Focus of the month").setDesc("The one habit that matters most").addText(t => t.setPlaceholder("Read 30 pages").setValue(this.focus.name).onChange(v => { this.focus.name = v; }));
    new Setting(el).setName("Everyday habits").setHeading();
    el.createEl("p", { cls: "setting-item-description", text: "Keep these few. Habits to avoid are drawn in red." });
    this.marks.forEach((m, i) => new Setting(el).setClass("mj-set")
      .addText(t => { t.setValue(m.name).onChange(v => { m.name = v; }); t.inputEl.setAttribute("aria-label", "Habit"); })
      .addDropdown(d => d.addOption("do", "Do").addOption("avoid", "Avoid").setValue(m.kind).onChange(v => { m.kind = v; }))
      .addExtraButton(b => b.setIcon("trash-2").setTooltip("Take off the page").onClick(() => { this.marks.splice(i, 1); this.show(); })));
    new Setting(el).addButton(b => b.setButtonText("Add a habit").onClick(() => { this.marks.push({ name: "", was: "", kind: "do" }); this.show(); }));
    new Setting(el).setName("Graphs").setHeading();
    el.createEl("p", { cls: "setting-item-description", text: "Things you give a number each day. Choose the lowest and highest number." });
    this.graphs.forEach((g, i) => new Setting(el).setClass("mj-set")
      .addText(t => { t.setValue(g.name).onChange(v => { g.name = v; }); t.inputEl.setAttribute("aria-label", "Graph"); })
      .addText(t => { t.setValue(String(g.min)).onChange(v => { g.min = v; }); t.inputEl.addClass("mj-short"); t.inputEl.setAttribute("aria-label", "Lowest"); })
      .addText(t => { t.setValue(String(g.max)).onChange(v => { g.max = v; }); t.inputEl.addClass("mj-short"); t.inputEl.setAttribute("aria-label", "Highest"); })
      .addExtraButton(b => b.setIcon("trash-2").setTooltip("Take off the page").onClick(() => { this.graphs.splice(i, 1); this.show(); })));
    if (this.graphs.length < 4) new Setting(el).addButton(b => b.setButtonText("Add a graph").onClick(() => { this.graphs.push({ name: "", was: "", min: 1, max: 5 }); this.show(); }));
    el.createEl("p", { cls: "setting-item-description", text: "Something you take off the page keeps its past entries in the note." });
    new Setting(el).addButton(b => b.setButtonText("Save").setCta().onClick(() => this.save()));
  }
  async save() {
    const marks = this.marks.filter(m => clean(m.name)), graphs = this.graphs.filter(g => clean(g.name));
    const all = [this.focus, ...marks, ...graphs].filter(x => clean(x.name)), names = all.map(x => clean(x.name).toLowerCase());
    const twice = names.find((n, i) => names.indexOf(n) !== i || n === "day" || n === MOMENT.toLowerCase());
    if (twice) { new Notice(`"${twice}" is used twice or is not allowed as a name. Please change it.`); return; }
    const bad = graphs.find(g => !(num(g.max, NaN) > num(g.min, NaN)));
    if (bad) { new Notice(`${clean(bad.name)}: the highest number must be bigger than the lowest.`); return; }
    const pairs = all.filter(x => x.was && clean(x.name) !== x.was).map(x => [x.was, clean(x.name)]);
    const old = this.spread.table.head || [];
    const clash = pairs.find(p => !same(p[0], p[1]) && old.some(h => same(h, p[1])) && !pairs.some(q => same(q[0], p[1])));
    if (clash) { new Notice(`"${clash[1]}" already has entries this month. Add it as a new habit instead of renaming.`, 8000); return; }
    await this.spread.plugin.saveSetup(this.spread.file, {
      month: this.spread.set.month, focus: clean(this.focus.name),
      habits: marks.filter(m => m.kind === "do").map(m => clean(m.name)), avoid: marks.filter(m => m.kind === "avoid").map(m => clean(m.name)),
      graphs: graphs.map(g => ({ name: clean(g.name), min: Number(g.min), max: Number(g.max) })), next: this.spread.set.next,
    }, pairs);
    this.close();
  }
}

// The journal's own page. In a normal reading page Obsidian unloads parts of a note while scrolling, which made the book jump.
class JournalView extends FileView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.navigation = true; }
  getViewType() { return VIEW; }
  getIcon() { return "notebook-pen"; }
  getDisplayText() { return this.file ? moment(this.file.basename.slice(0, 7), "YYYY-MM").format("MMMM YYYY") : "Journal"; }
  canAcceptExtension() { return false; }              // so another note opened in this tab gets its own kind of page; months come through setViewState
  async onLoadFile(file) {
    this.contentEl.empty(); this.contentEl.addClass("mj-view");
    const src = ((await this.app.vault.read(file)).match(BLOCK) || [])[1];
    if (this.file !== file) return;                    // another month was opened meanwhile
    this.spread = this.addChild(new Spread(this.contentEl.createDiv("mj-sheet"), this.plugin, src || "", file.path));
  }
  async onUnloadFile() { if (this.spread) this.removeChild(this.spread); this.spread = null; this.contentEl.empty(); }
  async onRename(file) { if (this.spread) this.spread.path = file.path; return super.onRename(file); }
  onPaneMenu(menu, source) {
    super.onPaneMenu(menu, source);
    menu.addItem(i => i.setTitle("Show as text").setIcon("text").onClick(() => { this.plugin.asText.add(this.leaf); this.leaf.setViewState({ type: "markdown", state: { file: this.file.path, mode: "source", source: true }, active: true }); }));
  }
}
const isMonth = path => new RegExp(`^${FOLDER}/\\d{4}-\\d{2} [^/]+\\.md$`).test(path || "");

class JournalSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.containerEl.empty();
    new Setting(this.containerEl).setName("Open on start").setDesc("Show this month's journal when Obsidian opens.")
      .addToggle(t => t.setValue(!!this.plugin.settings?.openOnStart).onChange(async v => {
        this.plugin.settings = { ...this.plugin.settings, openOnStart: v };
        await this.plugin.saveData(this.plugin.settings);
      }));
  }
}

module.exports = class MonthJournal extends Plugin {
  onload() {
    this.registerView(VIEW, leaf => new JournalView(leaf, this));
    // a month opened from anywhere (sidebar, link, search) gets the journal page straight away
    this.asText = new WeakSet();
    const plugin = this, proto = WorkspaceLeaf.prototype, before = proto.setViewState;
    const patched = function (state, ...rest) {
      const file = state?.state?.file;
      if (state?.type === "markdown" && isMonth(file) && !plugin.off && !plugin.asText.has(this)) state = { ...state, type: VIEW, state: { file } };
      else if (state?.type === "markdown" && !isMonth(file)) plugin.asText.delete(this);
      else if (state?.type === VIEW && file && !isMonth(file)) state = { ...state, type: "markdown", state: { file, mode: "preview" } };
      return before.call(this, state, ...rest);
    };
    proto.setViewState = patched;
    this.register(() => { this.off = true; if (proto.setViewState === patched) proto.setViewState = before; });
    this.registerMarkdownCodeBlockProcessor("month-journal", (src, el, ctx) => ctx.addChild(new Spread(el, this, src, ctx.sourcePath)));
    const now = () => this.openMonth(moment().format("YYYY-MM"));
    this.addRibbonIcon("notebook-pen", "Open this month's journal", now);
    this.addSettingTab(new JournalSettings(this.app, this));
    this.loadData().then(d => {
      this.settings = { openOnStart: false, ...d };
      if (this.settings.openOnStart && !this.off) this.app.workspace.onLayoutReady(now);
    });
    this.addCommand({ id: "open-month", name: "Open this month's journal", icon: "notebook-pen", callback: now });
  }
  async folder(path) {
    let at = "";
    for (const p of path.split("/")) { at = at ? at + "/" + p : p; if (!this.app.vault.getAbstractFileByPath(at)) await this.app.vault.createFolder(at); }
  }
  async saveSetup(file, set, pairs) {
    await this.app.vault.process(file, t => renameColumns(t, pairs).replace(BLOCK, () => block(set)));
  }
  // a new month starts with the habits of the month before it
  async openMonth(ym) {
    const path = monthPath(ym);
    let f = this.app.vault.getFileByPath(path);
    if (!f) {
      let set = { ...START };
      const before = this.app.vault.getMarkdownFiles().filter(x => x.parent?.path === FOLDER && /^\d{4}-\d{2} /.test(x.basename) && x.basename.slice(0, 7) < ym).sort((a, b) => b.basename.localeCompare(a.basename))[0];
      if (before) try { set = readSetup((await this.app.vault.read(before)).match(BLOCK)[1]); } catch (e) { console.warn("Month Journal: could not copy the set-up of", before.path, e); }
      await this.folder(FOLDER);
      f = await this.app.vault.create(path, monthNote({ ...set, month: ym, next: "" }));
      if (before && set.next) new Notice(`Your idea for this month was: ${set.next}`, 10000);
    }
    const open = this.app.workspace.getLeavesOfType(VIEW), there = open.find(l => l.getViewState().state?.file === path);
    if (there) { await this.app.workspace.revealLeaf(there); this.app.workspace.setActiveLeaf(there, { focus: true }); return; }
    const here = open.find(l => l === this.app.workspace.getMostRecentLeaf()) || this.app.workspace.getLeaf(false);
    await here.openFile(f);
  }
};
