export interface RetryStatusPresentation {
  label: string;
  detail: string;
}

export function retryStatusPresentation(message: string): RetryStatusPresentation {
  if (/\bEPROTO\b|TLS handshake failed|wrong version number/i.test(message)) {
    return {
      label: "Provider connection failed",
      detail:
        "TLS negotiation failed. Check the selected provider’s API URL, HTTPS setting, and port, then check any VPN or proxy. BloxBot won’t disable TLS verification or switch to an insecure connection automatically.",
    };
  }
  return { label: "Waiting to retry", detail: message };
}
