import React from 'react';

export const BrandMark: React.FC<{
  size?: number;
  className?: string;
  surface?: 'white' | 'transparent';
}> = ({ size = 36, className = '', surface = 'white' }) => (
  <div
    style={{ width: size, height: size }}
    className={`rounded-xl shrink-0 flex items-center justify-center ${
      surface === 'white'
        ? 'bg-white ring-1 ring-slate-200/80 shadow-xs p-1'
        : 'bg-transparent p-0'
    } ${className}`}
  >
    <img
      src="/glacetor-emblem.png"
      alt="Glacetor Remedies"
      width={size}
      height={size}
      className="w-full h-full object-contain block"
    />
  </div>
);

export const BrandWordmark: React.FC<{
  heightClass?: string;
  className?: string;
  framed?: boolean;
}> = ({ heightClass = 'h-9', className = '', framed = false }) => (
  <div
    className={
      framed
        ? `inline-flex items-center rounded-xl bg-white px-3.5 py-2 border border-slate-200/80 shadow-xs ${className}`
        : `inline-flex items-center ${className}`
    }
  >
    <img
      src="/glacetor-logo-transparent.png"
      alt="Glacetor Remedies Pvt. Ltd."
      className={`${heightClass} w-auto object-contain block`}
    />
  </div>
);

interface BrandLoaderProps {
  size?: number;
  label?: string;
  showFullLogo?: boolean;
  inline?: boolean;
  className?: string;
}

export const BrandLoader: React.FC<BrandLoaderProps> = ({
  size = 78,
  label = 'Loading Glacetor Remedies ERP...',
  showFullLogo = false,
  inline = false,
  className = '',
}) => {
  if (inline) {
    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 ${className}`}
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <span className="absolute inset-0 rounded-full border-2 border-cyan-400/30 border-t-[#0EA5B7] border-r-[#0F2744] animate-glacetor-orbit" />
        <img
          src="/glacetor-emblem.png"
          alt=""
          className="w-[74%] h-[74%] rounded-full object-contain bg-white p-[1px] animate-glacetor-breathe"
        />
      </span>
    );
  }

  return (
    <div
      className={`flex flex-col items-center justify-center gap-4 text-center ${className}`}
      role="status"
      aria-live="polite"
    >
      <div
        className="relative flex items-center justify-center"
        style={{ width: size + 28, height: size + 28 }}
      >
        {/* Outer rotating orbital ring */}
        <div
          className="absolute inset-0 rounded-full border-[3px] border-slate-200 border-t-[#0EA5B7] border-r-[#0F2744] animate-glacetor-orbit"
          aria-hidden="true"
        />
        {/* Secondary counter-rotating subtle accent arc */}
        <div
          className="absolute inset-1.5 rounded-full border border-transparent border-b-[#35B5C7]/60 border-l-[#242B64]/40 animate-glacetor-orbit-reverse"
          aria-hidden="true"
        />
        {/* Animated Transparent Glacetor Emblem on Crisp White Surface */}
        <div
          className="rounded-full bg-white shadow-sm ring-1 ring-slate-200/90 flex items-center justify-center animate-glacetor-breathe p-2"
          style={{ width: size, height: size }}
        >
          <img
            src="/glacetor-emblem.png"
            alt="Glacetor Remedies"
            width={size}
            height={size}
            className="w-full h-full object-contain"
          />
        </div>
      </div>

      {showFullLogo && <BrandWordmark heightClass="h-9 sm:h-11" framed />}

      {label && (
        <div className="text-xs sm:text-sm font-medium text-slate-600 tracking-tight">
          {label}
        </div>
      )}
    </div>
  );
};
