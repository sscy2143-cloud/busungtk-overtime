import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { apiPlugin } from './vite-api-plugin'

export default defineConfig({
  esbuild: {
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
  },
  plugins: [
    apiPlugin(),
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      workbox: {
        cleanupOutdatedCaches: true,
        // 엑셀·PDF·아이폰 사진 변환 도구는 크고 가끔만 쓰므로 미리 받지 않는다 (쓸 때 받음)
        globIgnores: ['**/node_modules/**/*', '**/{heic2any,exceljs,jspdf,html2canvas}*.js'],
      },
      manifest: {
        name: '부성TK 근태관리',
        short_name: '근태관리',
        description: '야근/잔업/휴가 관리 시스템',
        theme_color: '#2563eb',
        background_color: '#f8fafc',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.svg', sizes: '192x192', type: 'image/svg+xml' },
          { src: '/icon-512.svg', sizes: '512x512', type: 'image/svg+xml' },
        ],
      },
    }),
  ],
})
