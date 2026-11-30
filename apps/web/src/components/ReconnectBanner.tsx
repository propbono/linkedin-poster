import { oauthStartUrl, useAuthStatus } from '../api';

export function ReconnectBanner() {
  const { data, isLoading } = useAuthStatus();
  if (isLoading || !data) return null;

  if (!data.connected) {
    return (
      <div className="banner">
        <span>
          LinkedIn is not connected. Posts will stay in the queue until you connect.
        </span>
        <a href={oauthStartUrl()}>Connect LinkedIn</a>
      </div>
    );
  }

  if (data.expires_soon) {
    return (
      <div className="banner">
        <span>
          Your LinkedIn connection expires in{' '}
          {data.days_until_expiry != null ? `${data.days_until_expiry} day(s)` : 'soon'}.
          Reconnect to keep auto-posting working.
        </span>
        <a href={oauthStartUrl()}>Reconnect LinkedIn</a>
      </div>
    );
  }

  return null;
}
