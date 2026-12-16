import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ROOT_CLASS, host, setHost } from './host';
import { siteChat } from './site/chat';
import { fetchLive, putSiteLive } from './site/data';
import './styles.css';
import './site/site.css';

// 공개 사이트: 조작은 이 화면 안의 모의 변경, 대화는 VITE_OPS_INTEL_SEARCH 의 대화 서버, 관리 화면은 이 화면의 목록 창
setHost({ chat: siteChat(), productBase: (import.meta.env.VITE_PRODUCT_BASE as string | undefined) || undefined });

// 설치 데이터를 받은 뒤 화면을 띄운다(받지 못하면 제품 예시)
void fetchLive().then((s) => {
  putSiteLive(s);
  // 화면 이름은 설치 파일의 console.title, 없으면 제품 메뉴 이름
  if (s?.console?.title) setHost({ self: s.console.title });
  document.title = `XGEN ${host().self}`;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <div className={ROOT_CLASS}>
        <App />
      </div>
    </StrictMode>,
  );
});
