import { useLayoutEffect, useRef } from 'react';

const decodes = new WeakMap();

function decodePoster(image) {
  if (typeof image.decode === 'function') return image.decode();
  return new Promise((resolve, reject) => {
    if (image.complete) {
      if (image.naturalWidth) resolve();
      else reject();
      return;
    }
    image.addEventListener('load', resolve, { once: true });
    image.addEventListener('error', reject, { once: true });
  });
}

export function prepareShelfPoster(image) {
  if (!decodes.has(image)) {
    const decoded = decodePoster(image).then(
      () => { image.dataset.tvArtwork = 'ready'; },
      () => { image.dataset.tvArtwork = 'failed'; },
    );
    decodes.set(image, decoded);
  }
  return decodes.get(image);
}

export function TvShelfPoster({ src }) {
  const image = useRef(null);
  useLayoutEffect(() => { void prepareShelfPoster(image.current); }, [src]);
  return <img ref={image} className="tv-shelf-artwork" src={src} alt="" fetchPriority="high" decoding="async" />;
}
