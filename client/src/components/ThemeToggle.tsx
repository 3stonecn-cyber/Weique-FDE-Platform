// 主题切换：状态与 index.html 防闪烁脚本共用 localStorage 'wmc-theme' 与 html[data-theme]
import { useState } from 'react';

export type Theme = 'light' | 'dark';

export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return localStorage.getItem('wmc-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
  });
  const toggleTheme = () => {
    setTheme(prev => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('wmc-theme', next); } catch { /* 忽略 */ }
      document.documentElement.setAttribute('data-theme', next);
      return next;
    });
  };
  return { theme, toggleTheme };
}

/** 日/月切换按钮（太阳 = 当前深色点击切亮，月亮 = 当前亮色点击切深） */
export function ThemeToggle({ theme, onToggle, className = '' }: { theme: Theme; onToggle: () => void; className?: string }) {
  return (
    <button
      className={`pf-theme-btn ${className}`.trim()}
      onClick={onToggle}
      title={theme === 'dark' ? '切换为白色界面' : '切换为深色界面'}
      aria-label={theme === 'dark' ? '切换到白色界面' : '切换到深色界面'}
    >
      {theme === 'dark' ? (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
          <circle cx="12" cy="12" r="4.4" stroke="currentColor" strokeWidth="1.8" />
          <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M18.8 5.2l-1.6 1.6M6.8 17.2l-1.6 1.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
          <path d="M20.2 14.2A8.4 8.4 0 0 1 9.8 3.8a8.4 8.4 0 1 0 10.4 10.4Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}
