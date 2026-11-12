CREATE TABLE public.studio_generations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
 request_id uuid NOT NULL, provider text NOT NULL, generation_type text NOT NULL CHECK (generation_type IN ('text','image','video','audio','music')),
 model text NOT NULL, prompt text NOT NULL, status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','completed','failed')),
 created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz, provider_job_id text,
 asset_path text, thumbnail_url text, duration numeric, resolution text, usage jsonb, error_code text, error_message text, output_text text,
 UNIQUE(user_id, request_id)
);
GRANT SELECT ON public.studio_generations TO authenticated;
GRANT ALL ON public.studio_generations TO service_role;
ALTER TABLE public.studio_generations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Owners read private Studio history" ON public.studio_generations FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE INDEX studio_generations_owner_time ON public.studio_generations(user_id, created_at DESC);
CREATE OR REPLACE FUNCTION public.reserve_studio_generation(p_user_id uuid, p_request_id uuid, p_provider text, p_type text, p_model text, p_prompt text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE existing_id uuid; new_id uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
 SELECT id INTO existing_id FROM studio_generations WHERE user_id=p_user_id AND request_id=p_request_id;
 IF existing_id IS NOT NULL THEN RETURN existing_id; END IF;
 IF (SELECT count(*) FROM studio_generations WHERE user_id=p_user_id AND created_at > now()-interval '1 minute') >= 3 THEN RAISE EXCEPTION 'rate_limit'; END IF;
 INSERT INTO studio_generations(user_id,request_id,provider,generation_type,model,prompt) VALUES(p_user_id,p_request_id,p_provider,p_type,p_model,p_prompt) RETURNING id INTO new_id;
 RETURN new_id;
END; $$;
REVOKE ALL ON FUNCTION public.reserve_studio_generation(uuid,uuid,text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_studio_generation(uuid,uuid,text,text,text,text) TO service_role;