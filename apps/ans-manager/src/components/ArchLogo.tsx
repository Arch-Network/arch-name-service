import React from "react";

const ARCH_PATH =
  "M455.07 1900L367.07 1900L33.84 1899.96C12.79 1899.95 0 1877.16 11.08 1859.55L1108.54 119.75C1155.91 44.86 1237.52 0 1327.2 0C1416.88 0 1498.48 44.68 1545.86 119.75L2643.3 1859.55C2654.4 1877.16 2641.6 1899.96 2620.6 1899.96L2532.2 1899.96L2197.4 1900C2188.2 1900 2179.5 1895.36 2174.7 1887.58L1493.77 804.71C1475.73 776.16 1451.09 753.36 1422.52 737.61C1393.76 721.85 1361.23 713.33 1327.02 713.33C1258.58 713.33 1196.34 747.43 1160.24 804.71L477.83 1887.58C472.94 1895.36 464.28 1900 455.07 1900Z";

interface Props {
  height?: number;
  className?: string;
}

export const ArchLogo: React.FC<Props> = ({ height = 16, className }) => {
  const width = height * (2654.4 / 1900);
  return (
    <svg
      viewBox="0 0 2654.40 1900.00"
      width={width}
      height={height}
      className={className}
      role="img"
      aria-label="Arch ID"
      style={{ display: "block", flexShrink: 0 }}
    >
      <path fillRule="evenodd" clipRule="evenodd" d={ARCH_PATH} fill="#FF5E00" />
    </svg>
  );
};
