/** @type {import('tailwindcss').Config} */
module.exports = {
  // Scan the markup AND app.js so utility classes used in JS string templates
  // (e.g. the comparison-table rows, the loading spinner) survive purge.
  content: ["./public/index.html", "./public/app.js"],
  theme: {
    extend: {
      colors: {
        ink: "#15171c",       // primary near-black text (slightly cool)
        paper: "#f6f5f2",     // faintly warm off-white page background
        line: "#e3e1da",      // warm hairline borders
        faint: "#efede8",     // subtle fills / zebra rows
        muted: "#6b6f76",     // secondary text
        accent: "#e6007e",    // Medelite pink
        accentInk: "#b30062", // pink that passes contrast on light bg
        navy: "#1b2a6b",      // secondary headings / national series
        slateUI: "#8a90a6",   // state series
        good: "#157f4f",
        warn: "#b76e00",
        bad: "#c0362c"
      },
      fontFamily: {
        sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont',
               '"Segoe UI"', 'Roboto', 'Helvetica', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', '"SF Mono"', 'SFMono-Regular', 'Menlo', 'Consolas',
               '"Liberation Mono"', 'monospace']
      },
      letterSpacing: { widest2: '0.18em' },
      boxShadow: { panel: '0 1px 0 rgba(21,23,28,0.04), 0 1px 2px rgba(21,23,28,0.05)' },
      borderRadius: { sharp: '3px' }
    }
  },
  plugins: []
};
