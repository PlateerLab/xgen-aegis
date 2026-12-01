import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { fetchLive, putLive } from './cases/live';
import './styles.css';

// 설치 데이터를 받은 뒤 화면을 띄운다(받지 못하면 제품 예시)
void fetchLive().then((s) => {
  putLive(s);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
