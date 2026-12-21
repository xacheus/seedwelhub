import { useEffect, useRef, useState } from 'react';
import { cloudinaryUrl, cloudinarySrcSet, MEDIA_SIZES } from '../utils/media';
import useLowDataMode from '../hooks/useLowDataMode';

// Lazy-loading image with a graceful placeholder. Uses native loading="lazy"
// plus an optional fade-in once the image actually loads. Cloudinary URLs are
// delivered through the preset transforms (`preset`: card / detail / preview /
// avatar) and low-data mode — see src/utils/media.js. When the source is a
// Cloudinary URL a responsive `srcSet` + `sizes` is emitted so the browser only
// downloads the smallest rendition that fits the device, which is the single
// biggest image-data saving on metered connections.
export default function Image({
  src,
  alt = '',
  className = '',
  fallback,
  preset = 'card',
  sizes,
  // `priority` marks above-the-fold / hero images: they load eagerly and are
  // given fetch priority so the largest contentful paint lands fast. Everything
  // else stays lazy + low priority.
  priority = false,
  ...props
}) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef(null);
  const lowData = useLowDataMode();

  useEffect(() => {
    setLoaded(false);
    setError(false);
  }, [src]);

  const handleError = () => {
    setError(true);
  };

  const handleLoad = () => setLoaded(true);

  if (error && fallback) {
    return <div className={`img-fallback ${className}`} role="img" aria-label={alt}>{fallback}</div>;
  }

  const srcSet = cloudinarySrcSet(src, { preset, lowData });

  return (
    <div className={`img-wrap ${className}`}>
      <img
        ref={ref}
        src={cloudinaryUrl(src, { preset, lowData })}
        srcSet={srcSet}
        sizes={sizes || MEDIA_SIZES[preset] || undefined}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        fetchPriority={priority ? 'high' : 'low'}
        onLoad={handleLoad}
        onError={handleError}
        className={loaded ? 'img img--loaded' : 'img'}
        {...props}
      />
    </div>
  );
}
