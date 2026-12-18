import { useEffect, useRef, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { api } from "../api/client";
import { ErrorBox, Loading } from "../components/ui";

/**
 * The phone's share sheet opens /share?title=&text=&url= (Android puts most links in text). Post it once,
 * then open the new post, where the progress steps show it being read and written.
 */
export function SharePage() {
  const [params] = useSearchParams();
  const [postId, setPostId] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const sent = useRef(false);
  const body = { title: params.get("title"), text: params.get("text"), url: params.get("url") };
  const empty = !body.title && !body.text && !body.url;

  const send = () => {
    setError(null);
    api
      .share(body)
      .then((r) => setPostId(r.postId))
      .catch((err: unknown) => setError(err));
  };

  useEffect(() => {
    if (sent.current || empty) return;
    sent.current = true;
    send();
    // Runs once per share; the server also ignores the same link sent twice within 15 minutes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (empty) return <Navigate to="/" replace />;
  if (postId) return <Navigate to={`/posts/${postId}`} replace />;
  return (
    <div className="mx-auto max-w-xl p-6">
      {error ? <ErrorBox error={error} onRetry={send} /> : <Loading label="Starting a post from what you shared" />}
    </div>
  );
}
