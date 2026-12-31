import 'highlight.js/styles/atom-one-dark.css';
import './page-transitions.css';
import type { Metadata } from 'next';
import DynamicBackdropProvider from '../components/DynamicBackdropProvider';
import NavBar from '../components/NavBar';
import { PageReadinessProvider } from '../components/PageReadinessProvider';
import PageTransitionProvider, {
  PageTransitionContent,
} from '../components/PageTransitionProvider';
import {
  RadioAvailabilityGate,
  RadioAvailabilityProvider,
} from '../components/radio/RadioAvailabilityProvider';
import RadioWidget from '../components/radio/RadioWidget';
import ThemeRegistry from '../components/ThemeRegistry';

export const metadata: Metadata = {
  title: 'Midori AI Blog',
  description: 'Where Creativity and Innovation Blossom, Together',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <noscript>
          <style>
            {
              '.page-transition-scrim{display:none!important}.page-transition-root{visibility:visible!important}div[style*="visibility:hidden"],div[style*="visibility: hidden"]{visibility:visible!important}'
            }
          </style>
        </noscript>
        <PageReadinessProvider>
          <PageTransitionProvider>
            <ThemeRegistry>
              <RadioAvailabilityProvider>
                <NavBar />
                <DynamicBackdropProvider>
                  <PageTransitionContent>
                    {children}
                    <RadioAvailabilityGate>
                      <RadioWidget />
                    </RadioAvailabilityGate>
                  </PageTransitionContent>
                </DynamicBackdropProvider>
              </RadioAvailabilityProvider>
            </ThemeRegistry>
          </PageTransitionProvider>
        </PageReadinessProvider>
      </body>
    </html>
  );
}
