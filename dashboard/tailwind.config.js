/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        defence: {
          900: '#0b1329',
          800: '#111e3f',
          700: '#1b2d5a',
          600: '#253e7a',
          500: '#3252a1',
          400: '#4a6fc9',
          300: '#7594dc',
          200: '#a7bded',
          100: '#d7e1f9',
          50: '#edf2fc',
        },
        tactical: {
          emerald: '#10b981',
          amber: '#f59e0b',
          crimson: '#ef4444',
          slate: '#0f172a'
        }
      }
    },
  },
  plugins: [],
}
