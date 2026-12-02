// 系统 LOGO：由 1.0 起点节点 → 流动曲线 → AI 星芒 构成「迁移」意象
// 纯内联 SVG，无外部资源；渐变 id 使用 useId 避免同页多实例冲突
import React, { useId } from 'react';

export function LogoMark({ size = 38, className = '' }: { size?: number; className?: string }) {
  const raw = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const bg = `wmc-logo-bg-${raw}`;
  const flow = `wmc-logo-flow-${raw}`;
  const hl = `wmc-logo-hl-${raw}`;
  const glow = `wmc-logo-glow-${raw}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      className={`logo-mark ${className}`.trim()}
      role="img"
      aria-label="工作流迁移控制台 LOGO"
    >
      <defs>
        <linearGradient id={bg} x1="8" y1="3" x2="42" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#1D4ED8" />
          <stop offset="0.55" stopColor="#4338CA" />
          <stop offset="1" stopColor="#7C3AED" />
        </linearGradient>
        <linearGradient id={flow} x1="14" y1="32" x2="33" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#E0F2FE" />
          <stop offset="0.6" stopColor="#BAE6FD" />
          <stop offset="1" stopColor="#FFFFFF" />
        </linearGradient>
        <radialGradient id={hl} cx="0" cy="0" r="1" gradientTransform="translate(12 7) rotate(42) scale(30)">
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.34" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </radialGradient>
        <filter id={glow} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="1.6" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* 底板：深空蓝 → 靛 → 紫 的圆角方块 */}
      <rect x="1.5" y="1.5" width="45" height="45" rx="13" fill={`url(#${bg})`} />
      <rect x="1.5" y="1.5" width="45" height="45" rx="13" fill={`url(#${hl})`} />
      <rect x="2.3" y="2.3" width="43.4" height="43.4" rx="12.2" fill="none" stroke="#FFFFFF" strokeOpacity="0.2" />

      {/* Agent 轨道 */}
      <ellipse
        cx="24" cy="24" rx="17.4" ry="8" transform="rotate(-32 24 24)"
        fill="none" stroke="#E0F2FE" strokeOpacity="0.2" strokeWidth="1"
      />

      {/* 迁移流：起点 → 弧线 → 星芒 */}
      <path
        d="M13 31.5 C19 31.8 19.4 24 24.2 21.4 S30.4 16.6 31.6 15.4"
        fill="none" stroke={`url(#${flow})`} strokeWidth="2.4" strokeLinecap="round"
      />
      <path d="M32.6 13.9 L29.9 15.2 L31.3 17.4 Z" fill="#FFFFFF" filter={`url(#${glow})`} />

      {/* 1.0 起点：空心环 + 核心 */}
      <circle cx="13" cy="31.5" r="4.7" fill="#101A33" stroke="#93C5FD" strokeWidth="2" />
      <circle cx="13" cy="31.5" r="1.6" fill="#E0F2FE" />

      {/* 2.0 目标：AI 星芒 */}
      <path
        d="M36.6 5.6 C37.3 9.4 39.5 11.6 43.2 12.3 C39.5 13 37.3 15.2 36.6 19 C35.9 15.2 33.7 13 30 12.3 C33.7 11.6 35.9 9.4 36.6 5.6 Z"
        fill="#FFFFFF" filter={`url(#${glow})`}
      />
      <circle cx="36.6" cy="12.3" r="1.5" fill="#C7D2FE" />
    </svg>
  );
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand-lockup ${compact ? 'brand-lockup-compact' : ''}`.trim()}>
      <LogoMark size={compact ? 24 : 38} />
      <span className="brand-lockup-text">
        <span className="brand-lockup-title">工作流迁移控制台</span>
        {!compact && <span className="brand-lockup-sub">AI MIGRATION OS</span>}
      </span>
    </span>
  );
}
