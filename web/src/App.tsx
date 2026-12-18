import { lazy, useEffect, type ReactNode } from "react";
import { BrowserRouter, MemoryRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { ApiError, api, isDemo, setUnauthorizedHandler } from "./api/client";
import { Layout } from "./components/Layout";
import { ToastProvider } from "./components/toast";
import { Loading } from "./components/ui";
import { LoginPage } from "./pages/Login";

const TodayPage = lazy(() => import("./pages/Today").then((m) => ({ default: m.TodayPage })));
const InboxPage = lazy(() => import("./pages/Inbox").then((m) => ({ default: m.InboxPage })));
const PostsPage = lazy(() => import("./pages/Posts"));
const PostPage = lazy(() => import("./pages/post/PostPage").then((m) => ({ default: m.PostPage })));
const QueuePage = lazy(() => import("./pages/Queue").then((m) => ({ default: m.QueuePage })));
const PublishedPage = lazy(() => import("./pages/Published").then((m) => ({ default: m.PublishedPage })));
const WebsitePage = lazy(() => import("./pages/Website").then((m) => ({ default: m.WebsitePage })));
const NewsletterPage = lazy(() => import("./pages/Newsletter").then((m) => ({ default: m.NewsletterPage })));
const SourcesPage = lazy(() => import("./pages/Sources").then((m) => ({ default: m.SourcesPage })));
const AccountsPage = lazy(() => import("./pages/Accounts").then((m) => ({ default: m.AccountsPage })));
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));
const ActivityPage = lazy(() => import("./pages/Activity").then((m) => ({ default: m.ActivityPage })));
const TelegramDemoPage = lazy(() => import("./demo/TelegramDemo").then((m) => ({ default: m.TelegramDemoPage })));
const UsagePage = lazy(() => import("./pages/Usage").then((m) => ({ default: m.UsagePage })));
const SharePage = lazy(() => import("./pages/Share").then((m) => ({ default: m.SharePage })));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof ApiError && (err.status === 401 || err.status === 404)) && count < 2,
      refetchOnWindowFocus: true,
      staleTime: 10_000,
    },
  },
});

/** Sends the user to /login whenever the API answers 401. */
function UnauthorizedRedirect() {
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (loc.pathname !== "/login") {
        queryClient.clear();
        nav(`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`, { replace: true });
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [nav, loc]);
  return null;
}

function RequireAuth({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, staleTime: 60_000, retry: false });
  if (me.isPending) return <div className="p-8"><Loading label="Checking your session" /></div>;
  if (me.isError || !me.data?.authenticated) {
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  }
  return <>{children}</>;
}

/** Home screen shortcut "Post review": the newest post waiting for approval, else Today. */
function ReviewRedirect() {
  const dash = useQuery({ queryKey: ["dashboard"], queryFn: api.dashboard });
  if (dash.isPending) return <Loading label="Finding the post to review" />;
  const next = dash.data?.today.inReview.find((p) => p.status === "in_review") ?? dash.data?.today.inReview[0];
  return <Navigate to={next ? `/posts/${next.id}` : "/"} replace />;
}

/** The static preview build runs inside a sandboxed frame, so it routes in memory. */
function Router({ children }: { children: ReactNode }) {
  if (import.meta.env.VITE_ROUTER === "memory") return <MemoryRouter initialEntries={["/telegram"]}>{children}</MemoryRouter>;
  return <BrowserRouter>{children}</BrowserRouter>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <Router>
          <UnauthorizedRedirect />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              element={
                <RequireAuth>
                  <Layout />
                </RequireAuth>
              }
            >
              <Route index element={<TodayPage />} />
              <Route path="inbox" element={<InboxPage />} />
              <Route path="posts" element={<PostsPage />} />
              <Route path="posts/:id" element={<PostPage />} />
              <Route path="queue" element={<QueuePage />} />
              <Route path="published" element={<PublishedPage />} />
              <Route path="website" element={<WebsitePage />} />
              <Route path="newsletter" element={<NewsletterPage />} />
              <Route path="newsletter/:id" element={<NewsletterPage />} />
              <Route path="sources" element={<SourcesPage />} />
              <Route path="accounts" element={<AccountsPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="activity" element={<ActivityPage />} />
              <Route path="usage" element={<UsagePage />} />
              <Route path="review" element={<ReviewRedirect />} />
              <Route path="share" element={<SharePage />} />
              {isDemo() && <Route path="telegram" element={<TelegramDemoPage />} />}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </Router>
      </ToastProvider>
    </QueryClientProvider>
  );
}
