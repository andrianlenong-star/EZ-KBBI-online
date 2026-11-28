-- ============================================================================
-- EduZone KAMUS — Incremental Migration 008
-- Audit & Alignment: Profil Pengguna, Progres Belajar, Kolom user_profiles.admin,
-- Tabel user_achievement / user_achievements, game_sessions.wrong_count,
-- user_search_history, dan Storage Bucket avatars.
-- Aman, idempoten, TIDAK menghapus tabel atau data lama.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================================
-- 1. PENYELARASAN KOLOM & KEAMANAN user_profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT 'Pembelajar Bahasa',
  education_level TEXT NOT NULL DEFAULT 'Umum',
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  admin TEXT,
  xp INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 1,
  streak_days INTEGER NOT NULL DEFAULT 0,
  last_active_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT 'Pembelajar Bahasa',
  ADD COLUMN IF NOT EXISTS education_level TEXT NOT NULL DEFAULT 'Umum',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user',
  ADD COLUMN IF NOT EXISTS admin TEXT,
  ADD COLUMN IF NOT EXISTS xp INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS level INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS streak_days INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_active_date DATE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- Pastikan is_admin() memeriksa baik kolom role maupun kolom admin (text)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_profiles
    WHERE id = auth.uid()
      AND (
        role = 'admin'
        OR LOWER(COALESCE(admin, '')) IN ('admin', 'true', '1', 'yes', 'ya', 'superadmin')
      )
  );
$$ LANGUAGE sql SECURITY DEFINER STABLE;

-- Lindungi kolom sensitif (role, admin, xp, level, streak_days, last_active_date)
-- agar pengguna non-admin tidak dapat melakukan self-escalation dari frontend
CREATE OR REPLACE FUNCTION public.protect_profile_privileged_fields()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT public.is_admin() AND auth.role() <> 'service_role' THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.admin IS DISTINCT FROM OLD.admin
       OR NEW.xp IS DISTINCT FROM OLD.xp
       OR NEW.level IS DISTINCT FROM OLD.level
       OR NEW.streak_days IS DISTINCT FROM OLD.streak_days
       OR NEW.last_active_date IS DISTINCT FROM OLD.last_active_date THEN
      RAISE EXCEPTION 'Unauthorized modification of protected user profile attributes';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_protect_profile_fields ON public.user_profiles;
CREATE TRIGGER trg_protect_profile_fields
  BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileged_fields();

-- Pastikan trigger handle_new_user menyimpan Nama Tampilan dari metadata pendaftaran
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.user_profiles (id, display_name, role)
  VALUES (
    NEW.id,
    COALESCE(
      NULLIF(TRIM(NEW.raw_user_meta_data->>'display_name'), ''),
      NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''),
      SPLIT_PART(NEW.email, '@', 1),
      'Pembelajar Bahasa'
    ),
    'user'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP POLICY IF EXISTS "Users read own profile or public leaderboard fields" ON public.user_profiles;
CREATE POLICY "Users read own profile or public leaderboard fields"
  ON public.user_profiles
  FOR SELECT
  USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "Users update own non-privileged profile" ON public.user_profiles;
CREATE POLICY "Users update own non-privileged profile"
  ON public.user_profiles
  FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ============================================================================
-- 2. PENYELARASAN game_sessions (wrong_count & RLS)
-- ============================================================================
ALTER TABLE public.game_sessions
  ADD COLUMN IF NOT EXISTS wrong_count INTEGER NOT NULL DEFAULT 0;

UPDATE public.game_sessions
SET wrong_count = GREATEST(0, COALESCE(total_questions, 0) - COALESCE(correct_count, 0))
WHERE wrong_count = 0
  AND COALESCE(total_questions, 0) > COALESCE(correct_count, 0);

ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own game sessions" ON public.game_sessions;
CREATE POLICY "Users read own game sessions"
  ON public.game_sessions
  FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

-- ============================================================================
-- 3. KOMPATIBILITAS & RLS TABEL user_achievement / user_achievements
-- (Tidak membuat duplikat jika tabel tunggal user_achievement sudah ada)
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.user_achievement') IS NULL
     AND to_regclass('public.user_achievements') IS NULL THEN
    CREATE TABLE public.user_achievement (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      badge_code TEXT NOT NULL,
      badge_title TEXT NOT NULL,
      badge_description TEXT NOT NULL,
      awarded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(user_id, badge_code)
    );
  END IF;

  IF to_regclass('public.user_achievement') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.user_achievement ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users read own user_achievement" ON public.user_achievement';
    EXECUTE 'CREATE POLICY "Users read own user_achievement" ON public.user_achievement FOR SELECT USING (auth.uid() = user_id OR public.is_admin())';
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_user_achievement_user ON public.user_achievement(user_id, awarded_at DESC)';
  END IF;

  IF to_regclass('public.user_achievements') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.user_achievements ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS "Users read own user_achievements" ON public.user_achievements';
    EXECUTE 'CREATE POLICY "Users read own user_achievements" ON public.user_achievements FOR SELECT USING (auth.uid() = user_id OR public.is_admin())';
  END IF;
END $$;

-- ============================================================================
-- 4. RLS TABEL PROGRES, FAVORIT, RIWAYAT PENCARIAN, & AI CONVERSATIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_search_history (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  query_text TEXT NOT NULL,
  word_slug TEXT,
  searched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, query_text)
);

CREATE INDEX IF NOT EXISTS idx_user_search_history_user
  ON public.user_search_history(user_id, searched_at DESC);

ALTER TABLE public.user_search_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own search history" ON public.user_search_history;
CREATE POLICY "Users manage own search history"
  ON public.user_search_history
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

ALTER TABLE public.user_learning_progress ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own learning progress" ON public.user_learning_progress;
CREATE POLICY "Users manage own learning progress"
  ON public.user_learning_progress
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

ALTER TABLE public.user_favorites ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users manage own favorites" ON public.user_favorites;
CREATE POLICY "Users manage own favorites"
  ON public.user_favorites
  FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

ALTER TABLE public.ai_conversations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users read own AI conversations" ON public.ai_conversations;
CREATE POLICY "Users read own AI conversations"
  ON public.ai_conversations
  FOR SELECT
  USING (auth.uid() = user_id OR public.is_admin());

-- ============================================================================
-- 5. SUPABASE STORAGE BUCKET UNTUK FOTO PROFIL (avatars)
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  TRUE,
  2097152,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS "Public read avatars bucket" ON storage.objects;
CREATE POLICY "Public read avatars bucket"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS "Users upload own avatar" ON storage.objects;
CREATE POLICY "Users upload own avatar"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "Users update own avatar" ON storage.objects;
CREATE POLICY "Users update own avatar"
  ON storage.objects
  FOR UPDATE
  USING (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );

DROP POLICY IF EXISTS "Users delete own avatar" ON storage.objects;
CREATE POLICY "Users delete own avatar"
  ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'avatars'
    AND auth.uid()::text = (storage.foldername(name))[1]
  );
