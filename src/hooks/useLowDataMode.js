import { useEffect, useState } from 'react';
import { getLowDataMode, subscribeLowData } from '../utils/media';

/**
 * Reactive `lowData` flag — initialises synchronously from `getLowDataMode()`
 * (so SSR/first render match) and re-renders whenever Settings or another tab
 * changes the low-data preference.
 */
export default function useLowDataMode() {
  const [lowData, setLowData] = useState(getLowDataMode);
  useEffect(() => subscribeLowData((value) => setLowData(value)), []);
  return lowData;
}
