import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/cairo';
import '@fontsource-variable/inter';
import './globals.css';

export const metadata: Metadata = {
  title: 'المحاسبة المتقدمة للملفات | Advanced File Accounting',
  description:
    'نظام محاسبة ملفات متقدم بسهولة شبيهة بإكسل — Advanced file accounting with Excel-like simplicity.',
  applicationName: 'Advanced File Accounting',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#21695a',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var t=localStorage.getItem('afa.theme');var d=document.documentElement;if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){d.classList.add('dark')}var l=localStorage.getItem('afa.lang');if(l===undefined){}else if(l==='en'){d.lang='en';d.dir='ltr'}}catch(e){}`,
          }}
        />
      </head>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
