import { createBrowserClient } from '@supabase/ssr'

// Browser-side client. Uses the publishable key, so anything it can reach must
// be protected by RLS on the Supabase side, not by keeping this key secret.
export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  )
}
