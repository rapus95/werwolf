import './styles/main.css';
import { mountApp } from './ui/app.ts';

const root = document.getElementById('app');
if (root) {
  mountApp(root);
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./sw.js');
  });
}
