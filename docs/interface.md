# Interface and visual states

## Top bar

The panel indicator can be placed left or right of Activities, left or right of the calendar, or immediately left of Quick Settings. Its status presentation is dot, text, or both. The optional latency value is the best successful latency across online monitored links. Optional rate text follows the selected direction, label, units, font, and interval settings. Long labels are clipped with an ellipsis; accessible names preserve the selected full rate description.

## Quick menu structure

The Shell popup uses a rounded card-based layout. In order, it contains:

1. **Header row** — a **traffic pill** (`↓ received | ↑ sent` for today, shown when history is enabled) on the left and the **Check now** and **Settings** circles on the right. The pill is a button that opens the in-menu **Data usage** view. **Settings** closes the menu and opens the extension settings.
2. A list of eligible active interfaces. Each row shows its type/name, address context, state and a colored latency (green under 40 ms, yellow up to 100 ms, red above). The best link is tagged **Best**. Rows start **collapsed**; tapping one opens its read-only details (interface, router, internet, IPv4), and only one is open at a time. The open row is never remembered: closing the popup collapses everything.
3. The **speed pill** (52 px, split main action and refresh cap). Tapping it asks what to test; see [Speed tests and sounds](speed-and-alerts.md).
4. The **speed results card** (dial or compact numbers) once a test has run in this popup session.

If there are no active addressed links, the menu shows the no-link/checking state rather than inventing a gateway or interface.

## Data usage view

Tapping the traffic pill replaces the interfaces, speed pill and results with the **Data usage** view; the header row (pill, check, settings) is hidden there. It has:

- A title row with **Clear** (trash, with an inline "Clear all saved history?" Cancel/Clear confirmation) and **×** to go back.
- A **Today / Yesterday / All days ›** switch. Today and Yesterday filter this view; **All days ›** opens the extension settings directly on the History page.
- A totals card with received/sent values and a proportional bar.
- A **By hour** card listing every recorded hour of the selected day with a received/sent bar. With more than five hours the list scrolls inside the card and shows a visible scrollbar and an edge fade.

The view resets (closes) whenever the popup closes.

## Themes and color schemes

There are exactly two menu theme families: Ubuntu Yaru and GNOME Adwaita. The independent color-scheme preference follows the system or forces dark/light. The stylesheet applies corresponding light/dark surfaces, contrast, status colors, focus rings, badges, and speed-progress colors. Changing system appearance or the preference updates the active stylesheet without recreating monitoring state.

The extension's theme names are not a promise that every component uses upstream theme widget styling; its popup layout and most component styles are defined in `stylesheet.base.css` and emitted into `stylesheet.css` by `scripts/gen_skin.py`.

## Loading, checking, and interaction

At startup the menu summary begins in a checking state. A successful check updates the summary, last-checked time, interface list, and latency. Failures below the configured threshold remain part of the per-endpoint failure streak; the aggregate state changes only after enough failures. Refresh in the header starts a check immediately. The two header buttons have accessible names for keyboard and assistive-technology users.

Interface rows are expandable buttons (collapsed by default). Their drawers show informational fields (interface, status, router, internet, IP) and contain no connect/disconnect controls. The speed control, target chips and history buttons are keyboard-focusable.

## Speed-test visual states

The speed pill keeps its 52-pixel height while idle and while measuring. While testing it uses the theme accent (Yaru orange or Adwaita blue), reads **Running speed test…** with `<iface> · <phase> (<percent>%)`, spins the refresh cap and overlays a progress fill that follows elapsed time across latency, download and upload for every tested link. The results card below shows the live dial, then the final Arc/Dial/Compact result. After a test the pill reads, for example, `↓ 34.9 ↑ 35.3 Mb/s · enp8s0` (or `N links tested` for All). An offline result is immediate and no commands are started. Closing the popup clears the result (see [Speed tests and sounds](speed-and-alerts.md)).

## Preferences window

Preferences are grouped into seven pages: **Look**, **Top bar**, **History**, **Speed test**, **Monitoring**, **Alerts**, and **About**. The window uses a responsive navigation sidebar/content layout and collapses to a single-page navigation layout at narrow widths. This native settings UI is separate from the compact Shell popup.
