interface RevealButtonProps {
  label: string;
  title: string;
  disabled: boolean;
  onClick: () => void;
}

export function RevealButton({ label, title, disabled, onClick }: RevealButtonProps) {
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      className="btn btn-square btn-xs btn-ghost opacity-80 hover:opacity-100"
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        className="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="7" />
        <line x1="12" y1="1" x2="12" y2="5" />
        <line x1="12" y1="19" x2="12" y2="23" />
        <line x1="1" y1="12" x2="5" y2="12" />
        <line x1="19" y1="12" x2="23" y2="12" />
      </svg>
    </button>
  );
}
