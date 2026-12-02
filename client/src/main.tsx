import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import './styles-migration.css';
import './styles-simple.css';
import './styles-platform.css';
import './styles-build.css';
import './styles-prompt.css';
import './styles-prompt-v2.css';
import './styles-aibuild.css';
import './styles-theme.css'; // 主题系统（亮色深空升级 + 深色覆盖），最后导入确保覆盖优先

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
