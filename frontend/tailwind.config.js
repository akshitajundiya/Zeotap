/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        sev: {
          P0: "#ef4444",
          P1: "#f97316",
          P2: "#eab308",
          P3: "#22c55e",
        },
        ink: "#0b0d10",
        panel: "#13171c",
        panel2: "#1a1f26",
        edge: "#252b34",
      },
      fontFamily: {
        mono: ["ui-monospace", "Menlo", "Consolas", "monospace"],
      },
    },
  },
  plugins: [],
};
