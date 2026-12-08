import './styles/main.css';
import { initPwaUpdater } from './pwa/updater.ts';
import { mountApp } from './ui/app.ts';

const root = document.getElementById('app');
if (root) {
  mountApp(root);
}

initPwaUpdater();
