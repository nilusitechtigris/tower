import './styles/tokens.css';
import './styles/base.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createClient } from './client/create';

const HOSTED_FONTS = 'https://fonts.googleapis.com/css2?family=B612:wght@400;700&family=B612+Mono:wght@400;700&display=swap';

if (import.meta.env.MODE === 'demo') {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = HOSTED_FONTS;
  document.head.append(link);
} else {
  void import('./styles/fonts');
}

createRoot(document.getElementById('root')!).render(<App client={createClient()} />);
