/** The HTML report's styles. The colours are the logo's blues and greys, and each text colour is readable on its ground. */
export const REPORT_STYLES = `
:root {
	color-scheme: light dark;
	--ground: #f8fafc; --panel: #ffffff; --line: #cbd5e1; --text: #0f172a; --muted: #475569; --accent: #0369a1;
	--logo-web: #0ea5e9; --logo-line: #0f172a; --logo-glass: #ffffff;
	--good: #166534; --good-ground: #dcfce7; --bad: #991b1b; --bad-ground: #fee2e2;
	--warn: #854d0e; --warn-ground: #fef9c3; --info: #075985; --info-ground: #e0f2fe;
}
@media (prefers-color-scheme: dark) {
	:root {
		--ground: #0f172a; --panel: #1e293b; --line: #475569; --text: #f8fafc; --muted: #cbd5e1; --accent: #7dd3fc;
		--logo-web: #38bdf8; --logo-line: #f8fafc; --logo-glass: #0f172a;
		--good: #bbf7d0; --good-ground: #14532d; --bad: #fecaca; --bad-ground: #7f1d1d;
		--warn: #fef08a; --warn-ground: #713f12; --info: #bae6fd; --info-ground: #0c4a6e;
	}
}
* { box-sizing: border-box; }
body {
	margin: 0; background: var(--ground); color: var(--text);
	font: 16px/1.5 system-ui, "Segoe UI", Roboto, Arial, sans-serif; overflow-wrap: anywhere;
}
header, main, footer { max-width: 1400px; margin: 0 auto; padding: 16px 24px; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.skip { position: absolute; left: -9999px; }
.skip:focus { left: 8px; top: 8px; padding: 8px; background: var(--panel); }
.brand { display: flex; align-items: center; gap: 16px; }
.brand svg { flex: none; width: 64px; height: 64px; }
.logo-web { stroke: var(--logo-web); }
.logo-line { stroke: var(--logo-line); }
.logo-glass { fill: var(--logo-glass); stroke: var(--logo-web); }
h1 { margin: 0; font-size: 1.6rem; line-height: 1.2; }
h2 { margin: 0; font-size: 1.25rem; }
main { padding-top: 0; }
p, dl { margin: 8px 0; }
.muted { color: var(--muted); }
.count { padding: 1px 8px; border-radius: 99px; background: var(--info-ground); color: var(--info); font-size: 0.875rem; }
.notice { margin: 16px 0; padding: 12px 16px; border-left: 4px solid; background: var(--warn-ground); color: var(--warn); }
.notice ul { margin: 4px 0; padding-left: 20px; }
.counts { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 8px; }
.counts div { padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
.counts dt { color: var(--muted); font-size: 0.875rem; }
.counts dd { margin: 0; font-size: 1.5rem; font-weight: 700; }
.counts .bad dd { color: var(--bad); }
.counts .warn dd { color: var(--warn); }
nav ul { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 16px 0; padding: 0; list-style: none; }
section { margin: 32px 0; }
.tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin: 8px 0; }
input, select, button {
	min-height: 36px; padding: 4px 10px; border: 1px solid var(--muted); border-radius: 6px;
	background: var(--panel); color: var(--text); font: inherit;
}
input, select { max-width: 100%; }
button { cursor: pointer; }
button[aria-disabled="true"] { opacity: 0.5; cursor: default; }
.pager { display: flex; align-items: center; gap: 8px; }
table { width: 100%; border-collapse: collapse; border: 1px solid var(--line); background: var(--panel); font-size: 0.9rem; }
th, td { padding: 8px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
td:first-child { min-width: 200px; }
th { padding: 0; background: var(--ground); overflow-wrap: normal; }
th button { width: 100%; border: 0; border-radius: 0; background: none; font-weight: 700; text-align: left; }
th[aria-sort="ascending"] button::after { content: " ▲"; }
th[aria-sort="descending"] button::after { content: " ▼"; }
.badge { padding: 1px 8px; border-radius: 99px; background: var(--info-ground); color: var(--info); white-space: nowrap; }
.badge.ok { background: var(--good-ground); color: var(--good); }
.badge.broken { background: var(--bad-ground); color: var(--bad); }
.badge.blocked, .badge.unchecked { background: var(--warn-ground); color: var(--warn); }
.places { margin: 0; padding-left: 18px; }
summary { cursor: pointer; }
summary h2 { display: inline; }
.tree, .tree ul { list-style: none; padding-left: 20px; }
.tree { padding-left: 0; }
.tree li { margin: 4px 0; }
.settings { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; }
.settings dd { margin: 0; }
footer { color: var(--muted); font-size: 0.875rem; }
@media (max-width: 760px) {
	header, main, footer { padding: 12px; }
	.tools label, .tools input { width: 100%; }
	table, thead, tbody, tr, td { display: block; }
	thead tr { display: flex; flex-wrap: wrap; }
	thead th { border: 0; }
	tbody tr { padding: 8px 0; border-bottom: 2px solid var(--line); }
	td { padding: 2px 10px; border: 0; }
	td:empty { display: none; }
	td:not(:first-child)::before { content: attr(data-label) ": "; color: var(--muted); }
	.places { display: inline-block; vertical-align: top; }
}
@media print {
	.tools, .pager, nav, .skip { display: none; }
}
`;
