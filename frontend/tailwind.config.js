/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        socgo: {
          DEFAULT: '#2563EB',
          hover: '#1D4ED8',
          tint: '#EAF1FF',
          navy: '#142443',
          accent: '#F97316',
          accentTint: '#FFF0E5',
          canvas: '#F6F8FC',
          border: '#E4E9F2',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Arial', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
