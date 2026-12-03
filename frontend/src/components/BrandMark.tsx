/**
 * Custom geometric PragatiShala emblem: an ascending step-and-horizon mark
 * rendered inline so it inherits theme sizing cleanly and remains crisp at all DPIs.
 */
export interface BrandMarkProps {
  size?: number;
  decorative?: boolean;
}

export default function BrandMark({ size = 28, decorative = true }: BrandMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden={decorative ? "true" : undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "PragatiShala emblem"}
      style={{ display: "block", flexShrink: 0 }}
    >
      <rect width="64" height="64" rx="14" fill="#F3EDE3" stroke="#E4DDD2" strokeWidth="2" />
      <path
        d="M14 44L28 30L36 38L50 20"
        stroke="#B8421B"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M40 20H50V30"
        stroke="#B8421B"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="14" y="48" width="36" height="4" rx="2" fill="#0F5E59" />
    </svg>
  );
}
