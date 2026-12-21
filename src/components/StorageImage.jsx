import React, { useEffect, useRef, useState } from 'react';
import {
  isStoredStorageObject,
  loadStorageImageUrl,
  resolveStorageImageFallback
} from '../utils/storageImageHelpers';

export default function StorageImage({ src, alt = '', variant = 'thumb', onError, ...rest }) {
  const source = src || '';
  const effectiveVariant = variant === 'original' ? 'original' : 'thumb';
  const stateKey = `${effectiveVariant}:${source}`;
  const isStoredObject = isStoredStorageObject(source);
  const [resolvedFor, setResolvedFor] = useState(stateKey);
  const [url, setUrl] = useState(isStoredObject ? '' : source);
  const fallbackTriedRef = useRef(false);

  if (stateKey !== resolvedFor) {
    setResolvedFor(stateKey);
    setUrl(isStoredStorageObject(source) ? '' : source);
  }

  useEffect(() => {
    let cancel = false;
    fallbackTriedRef.current = effectiveVariant === 'original';
    if (!isStoredStorageObject(source)) return undefined;
    loadStorageImageUrl(source, effectiveVariant).then((next) => {
      if (!cancel) setUrl(next || '');
    });
    return () => {
      cancel = true;
    };
  }, [source, effectiveVariant]);

  const handleError = async (event) => {
    const nextUrl = await resolveStorageImageFallback({
      source,
      variant: effectiveVariant,
      currentUrl: url,
      fallbackTried: fallbackTriedRef.current,
      markFallbackTried: () => {
        fallbackTriedRef.current = true;
      }
    });
    setUrl(nextUrl || '');
    onError?.(event);
  };

  if (!url) return null;
  return <img key={stateKey} src={url} alt={alt} onError={handleError} {...rest} />;
}
