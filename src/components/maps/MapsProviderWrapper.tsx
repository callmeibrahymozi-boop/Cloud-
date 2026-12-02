import React from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { MapPinOff } from 'lucide-react';

interface MapsProviderWrapperProps {
  children: React.ReactNode;
}

export const MapsProviderWrapper: React.FC<MapsProviderWrapperProps> = ({ children }) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined;

  if (!apiKey) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-center text-xs text-amber-900 space-y-2">
        <MapPinOff className="h-6 w-6 mx-auto text-amber-700" />
        <p className="font-bold">Google Maps API Key Not Configured</p>
        <p className="text-[11px] text-amber-800">
          Set <code>VITE_GOOGLE_MAPS_API_KEY</code> in the environment configuration to render interactive venue and student location maps.
        </p>
      </div>
    );
  }

  return (
    <APIProvider
      apiKey={apiKey}
      libraries={['marker']}
      language="en"
      onError={(err) => {
        const msg = String(err || '');
        if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
      }}
    >
      {children}
    </APIProvider>
  );
};
