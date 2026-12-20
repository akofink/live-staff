export function ChunkLoadError({ feature }: { readonly feature: string }) {
  return (
    <div>
      <p role="alert">{feature} could not load. Reconnect if offline, then reload the page to retry.</p>
      <button type="button" onClick={() => window.location.reload()}>Reload page</button>
    </div>
  );
}
