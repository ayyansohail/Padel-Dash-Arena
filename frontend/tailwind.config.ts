import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        maidan: {
          blue: "#1298DC",
          blueDark: "#0E7FB9",
          bg: "#F3F5F7",
          amber: "#F2A91E",
          emerald: "#0E6A47",
        },
      },
    },
  },
  plugins: [],
};

export default config;
