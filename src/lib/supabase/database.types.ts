export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      course_access_grants: {
        Row: {
          id: string
          course_id: string
          learner_email: string
          granted_by: string
          claimed_by: string | null
          claimed_at: string | null
          access_status: "pending" | "granted" | "preserved" | "revoked" | "conflict"
          created_at: string
          updated_at: string
          revoked_at: string | null
        }
        Insert: never
        Update: never
        Relationships: []
      }
      account_action_requests: {
        Row: {
          email: string | null
          id: string
          requested_at: string | null
          requested_by: string
          resolved_at: string | null
          resolved_by: string | null
          status: string
          type: string
          updated_at: string | null
        }
        Insert: {
          email?: string | null
          id: string
          requested_at?: string | null
          requested_by: string
          resolved_at?: string | null
          resolved_by?: string | null
          status: string
          type: string
          updated_at?: string | null
        }
        Update: {
          email?: string | null
          id?: string
          requested_at?: string | null
          requested_by?: string
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          type?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      advisor_conversations: {
        Row: {
          created_at: string
          id: string
          teacher_id: string
          title: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          id?: string
          teacher_id: string
          title?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          teacher_id?: string
          title?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      advisor_documents: {
        Row: {
          chunk_index: number
          content: string
          embedding: string
          id: number
          source_id: string
          token_count: number | null
          updated_at: string
        }
        Insert: {
          chunk_index: number
          content: string
          embedding: string
          id?: number
          source_id: string
          token_count?: number | null
          updated_at?: string
        }
        Update: {
          chunk_index?: number
          content?: string
          embedding?: string
          id?: number
          source_id?: string
          token_count?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      advisor_messages: {
        Row: {
          content: string
          conversation_id: string
          created_at: string
          id: number
          role: string
        }
        Insert: {
          content: string
          conversation_id: string
          created_at?: string
          id?: number
          role: string
        }
        Update: {
          content?: string
          conversation_id?: string
          created_at?: string
          id?: number
          role?: string
        }
        Relationships: [
          {
            foreignKeyName: "advisor_messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "advisor_conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      ai_usage: {
        Row: {
          course_id: string
          created_at: string
          id: number
          kind: string
          lesson_id: string
          owner_id: string
          seconds: number
        }
        Insert: {
          course_id: string
          created_at?: string
          id?: number
          kind: string
          lesson_id: string
          owner_id: string
          seconds: number
        }
        Update: {
          course_id?: string
          created_at?: string
          id?: number
          kind?: string
          lesson_id?: string
          owner_id?: string
          seconds?: number
        }
        Relationships: [
          {
            foreignKeyName: "ai_usage_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      audit_log: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string
          created_at: string | null
          id: string
          metadata: Json | null
          summary: string
          target_id: string
          target_type: string
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id: string
          created_at?: string | null
          id: string
          metadata?: Json | null
          summary: string
          target_id: string
          target_type: string
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string
          created_at?: string | null
          id?: string
          metadata?: Json | null
          summary?: string
          target_id?: string
          target_type?: string
        }
        Relationships: []
      }
      certificates: {
        Row: {
          authority_label: string
          course_category: string
          course_id: string
          course_slug: string
          course_title: string
          created_at: string
          enrollment_id: string
          hide_platform_brand: boolean
          id: string
          issued_at: string | null
          sponsor_logo_url: string | null
          status: string
          student_full_name: string | null
          teacher_name: string | null
          teacher_signature_url: string | null
          updated_at: string
          user_id: string
          verification_code: string
        }
        Insert: {
          authority_label?: string
          course_category: string
          course_id: string
          course_slug: string
          course_title: string
          created_at?: string
          enrollment_id: string
          hide_platform_brand?: boolean
          id: string
          issued_at?: string | null
          sponsor_logo_url?: string | null
          status?: string
          student_full_name?: string | null
          teacher_name?: string | null
          teacher_signature_url?: string | null
          updated_at?: string
          user_id: string
          verification_code: string
        }
        Update: {
          authority_label?: string
          course_category?: string
          course_id?: string
          course_slug?: string
          course_title?: string
          created_at?: string
          enrollment_id?: string
          hide_platform_brand?: boolean
          id?: string
          issued_at?: string | null
          sponsor_logo_url?: string | null
          status?: string
          student_full_name?: string | null
          teacher_name?: string | null
          teacher_signature_url?: string | null
          updated_at?: string
          user_id?: string
          verification_code?: string
        }
        Relationships: [
          {
            foreignKeyName: "certificates_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "certificates_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "certificates_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      checkout_locks: {
        Row: {
          acquired_at: string
          checkout_session_id: string | null
          checkout_url: string | null
          claimed_at: string
          course_id: string | null
          expires_at: string | null
          lock_key: string
          order_id: string | null
          updated_at: string
          user_id: string | null
        }
        Insert: {
          acquired_at?: string
          checkout_session_id?: string | null
          checkout_url?: string | null
          claimed_at?: string
          course_id?: string | null
          expires_at?: string | null
          lock_key: string
          order_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Update: {
          acquired_at?: string
          checkout_session_id?: string | null
          checkout_url?: string | null
          claimed_at?: string
          course_id?: string | null
          expires_at?: string | null
          lock_key?: string
          order_id?: string | null
          updated_at?: string
          user_id?: string | null
        }
        Relationships: []
      }
      community_comments: {
        Row: {
          author_id: string
          author_name: string
          author_role: string
          body: string
          course_slug: string
          created_at: string | null
          id: string
          parent_id: string | null
          post_id: string
          updated_at: string | null
        }
        Insert: {
          author_id: string
          author_name: string
          author_role: string
          body: string
          course_slug: string
          created_at?: string | null
          id?: string
          parent_id?: string | null
          post_id: string
          updated_at?: string | null
        }
        Update: {
          author_id?: string
          author_name?: string
          author_role?: string
          body?: string
          course_slug?: string
          created_at?: string | null
          id?: string
          parent_id?: string | null
          post_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "community_comments_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "community_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "community_comments_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "community_posts"
            referencedColumns: ["id"]
          },
        ]
      }
      community_post_likes: {
        Row: {
          created_at: string
          liker_id: string
          post_id: string
        }
        Insert: {
          created_at?: string
          liker_id: string
          post_id: string
        }
        Update: {
          created_at?: string
          liker_id?: string
          post_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "community_post_likes_post_id_fkey"
            columns: ["post_id"]
            isOneToOne: false
            referencedRelation: "community_posts"
            referencedColumns: ["id"]
          },
        ]
      }
      community_posts: {
        Row: {
          accepted_comment_id: string | null
          author_id: string
          author_name: string
          author_role: string
          body: string
          category: string
          course_slug: string
          created_at: string | null
          id: string
          lesson_id: string | null
          lesson_title: string | null
          pinned: boolean | null
          title: string | null
          updated_at: string | null
        }
        Insert: {
          accepted_comment_id?: string | null
          author_id: string
          author_name: string
          author_role: string
          body: string
          category: string
          course_slug: string
          created_at?: string | null
          id?: string
          lesson_id?: string | null
          lesson_title?: string | null
          pinned?: boolean | null
          title?: string | null
          updated_at?: string | null
        }
        Update: {
          accepted_comment_id?: string | null
          author_id?: string
          author_name?: string
          author_role?: string
          body?: string
          category?: string
          course_slug?: string
          created_at?: string | null
          id?: string
          lesson_id?: string | null
          lesson_title?: string | null
          pinned?: boolean | null
          title?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      community_reports: {
        Row: {
          comment_id: string | null
          course_slug: string
          created_at: string | null
          detail: string | null
          id: string
          post_id: string
          reason: string
          reporter_email: string | null
          reporter_id: string
          reporter_name: string
          status: string
          target_author_id: string
          target_author_name: string
          target_type: string
          updated_at: string | null
        }
        Insert: {
          comment_id?: string | null
          course_slug: string
          created_at?: string | null
          detail?: string | null
          id?: string
          post_id: string
          reason: string
          reporter_email?: string | null
          reporter_id: string
          reporter_name: string
          status?: string
          target_author_id: string
          target_author_name: string
          target_type: string
          updated_at?: string | null
        }
        Update: {
          comment_id?: string | null
          course_slug?: string
          created_at?: string | null
          detail?: string | null
          id?: string
          post_id?: string
          reason?: string
          reporter_email?: string | null
          reporter_id?: string
          reporter_name?: string
          status?: string
          target_author_id?: string
          target_author_name?: string
          target_type?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      course_assets: {
        Row: {
          bunny_video_id: string | null
          content_type: string
          course_id: string
          created_at: string | null
          download_url: string | null
          file_name: string
          id: string
          is_preview: boolean
          kind: string
          lesson_id: string | null
          module_id: string | null
          owner_id: string
          position: number | null
          size: number
          storage_path: string
          title: string | null
          updated_at: string | null
        }
        Insert: {
          bunny_video_id?: string | null
          content_type: string
          course_id: string
          created_at?: string | null
          download_url?: string | null
          file_name: string
          id: string
          is_preview?: boolean
          kind: string
          lesson_id?: string | null
          module_id?: string | null
          owner_id: string
          position?: number | null
          size: number
          storage_path: string
          title?: string | null
          updated_at?: string | null
        }
        Update: {
          bunny_video_id?: string | null
          content_type?: string
          course_id?: string
          created_at?: string | null
          download_url?: string | null
          file_name?: string
          id?: string
          is_preview?: boolean
          kind?: string
          lesson_id?: string | null
          module_id?: string | null
          owner_id?: string
          position?: number | null
          size?: number
          storage_path?: string
          title?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "course_assets_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      course_commerce_settings: {
        Row: {
          course_id: string
          created_at: string
          owner_id: string
          tax_collection: boolean
          tax_regions: Json
          tax_registration_id: string | null
          updated_at: string
        }
        Insert: {
          course_id: string
          created_at?: string
          owner_id: string
          tax_collection?: boolean
          tax_regions?: Json
          tax_registration_id?: string | null
          updated_at?: string
        }
        Update: {
          course_id?: string
          created_at?: string
          owner_id?: string
          tax_collection?: boolean
          tax_regions?: Json
          tax_registration_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_commerce_settings_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: true
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "course_commerce_settings_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      course_coupon_reservations: {
        Row: {
          coupon_id: string
          created_at: string
          expires_at: string
          order_id: string
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          coupon_id: string
          created_at?: string
          expires_at: string
          order_id: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          coupon_id?: string
          created_at?: string
          expires_at?: string
          order_id?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_coupon_reservations_coupon_id_fkey"
            columns: ["coupon_id"]
            isOneToOne: false
            referencedRelation: "course_coupons"
            referencedColumns: ["id"]
          },
        ]
      }
      course_coupons: {
        Row: {
          active: boolean
          code: string
          course_id: string
          created_at: string
          expires_at: string | null
          id: string
          max_redemptions: number | null
          owner_id: string
          percent_off: number
          redeemed_count: number
          updated_at: string
        }
        Insert: {
          active?: boolean
          code: string
          course_id: string
          created_at?: string
          expires_at?: string | null
          id?: string
          max_redemptions?: number | null
          owner_id: string
          percent_off: number
          redeemed_count?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          code?: string
          course_id?: string
          created_at?: string
          expires_at?: string | null
          id?: string
          max_redemptions?: number | null
          owner_id?: string
          percent_off?: number
          redeemed_count?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_coupons_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "course_coupons_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      course_deletions: {
        Row: {
          attempts: number
          bunny_assets: Json
          course_created_at: string | null
          course_id: string
          finished_at: string | null
          last_error: string | null
          last_progress_at: string | null
          owner_id: string
          requested_at: string
          result: Json
          stalled_runs: number
          status: string
          title: string
        }
        Insert: {
          attempts?: number
          bunny_assets?: Json
          course_created_at?: string | null
          course_id: string
          finished_at?: string | null
          last_error?: string | null
          last_progress_at?: string | null
          owner_id: string
          requested_at?: string
          result?: Json
          stalled_runs?: number
          status?: string
          title?: string
        }
        Update: {
          attempts?: number
          bunny_assets?: Json
          course_created_at?: string | null
          course_id?: string
          finished_at?: string | null
          last_error?: string | null
          last_progress_at?: string | null
          owner_id?: string
          requested_at?: string
          result?: Json
          stalled_runs?: number
          status?: string
          title?: string
        }
        Relationships: []
      }
      course_event_rsvps: {
        Row: {
          attendee_email: string | null
          attendee_name: string
          course_slug: string
          created_at: string
          event_id: string
          status: string
          uid: string
          updated_at: string
          user_id: string
        }
        Insert: {
          attendee_email?: string | null
          attendee_name: string
          course_slug: string
          created_at?: string
          event_id: string
          status: string
          uid: string
          updated_at?: string
          user_id: string
        }
        Update: {
          attendee_email?: string | null
          attendee_name?: string
          course_slug?: string
          created_at?: string
          event_id?: string
          status?: string
          uid?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_event_rsvps_event_id_fkey"
            columns: ["event_id"]
            isOneToOne: false
            referencedRelation: "course_events"
            referencedColumns: ["id"]
          },
        ]
      }
      course_events: {
        Row: {
          course_id: string
          course_slug: string
          course_title: string
          created_at: string
          description: string
          external_url: string
          id: string
          owner_id: string
          recording_asset_id: string | null
          starts_at: string
          status: string
          title: string
          type: string
          updated_at: string
        }
        Insert: {
          course_id: string
          course_slug: string
          course_title: string
          created_at?: string
          description: string
          external_url: string
          id?: string
          owner_id: string
          recording_asset_id?: string | null
          starts_at: string
          status: string
          title: string
          type: string
          updated_at?: string
        }
        Update: {
          course_id?: string
          course_slug?: string
          course_title?: string
          created_at?: string
          description?: string
          external_url?: string
          id?: string
          owner_id?: string
          recording_asset_id?: string | null
          starts_at?: string
          status?: string
          title?: string
          type?: string
          updated_at?: string
        }
        Relationships: []
      }
      course_lesson_content: {
        Row: {
          content_text: string | null
          course_id: string
          created_at: string
          external_url: string | null
          lesson_id: string
          updated_at: string
        }
        Insert: {
          content_text?: string | null
          course_id: string
          created_at?: string
          external_url?: string | null
          lesson_id: string
          updated_at?: string
        }
        Update: {
          content_text?: string | null
          course_id?: string
          created_at?: string
          external_url?: string | null
          lesson_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_lesson_content_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      course_messages: {
        Row: {
          body: string
          course_id: string
          course_title: string
          created_at: string
          id: string
          sender_id: string
          student_id: string
          student_name: string
          teacher_id: string
        }
        Insert: {
          body: string
          course_id: string
          course_title?: string
          created_at?: string
          id?: string
          sender_id: string
          student_id: string
          student_name?: string
          teacher_id: string
        }
        Update: {
          body?: string
          course_id?: string
          course_title?: string
          created_at?: string
          id?: string
          sender_id?: string
          student_id?: string
          student_name?: string
          teacher_id?: string
        }
        Relationships: []
      }
      course_reviews: {
        Row: {
          author_name: string
          body: string | null
          course_id: string
          created_at: string | null
          id: string
          rating: number
          status: string
          updated_at: string | null
        }
        Insert: {
          author_name: string
          body?: string | null
          course_id: string
          created_at?: string | null
          id: string
          rating: number
          status?: string
          updated_at?: string | null
        }
        Update: {
          author_name?: string
          body?: string | null
          course_id?: string
          created_at?: string | null
          id?: string
          rating?: number
          status?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "course_reviews_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      course_subscriptions: {
        Row: {
          cancel_at_period_end: boolean
          course_id: string | null
          course_slug: string | null
          created_at: string
          currency: string | null
          current_period_end: string | null
          id: string
          interval: string | null
          latest_invoice_id: string | null
          offer_id: string | null
          past_due: boolean
          price_amount_minor: number | null
          price_id: string | null
          status: string
          stripe_customer_id: string | null
          stripe_subscription_id: string | null
          teacher_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          cancel_at_period_end?: boolean
          course_id?: string | null
          course_slug?: string | null
          created_at?: string
          currency?: string | null
          current_period_end?: string | null
          id: string
          interval?: string | null
          latest_invoice_id?: string | null
          offer_id?: string | null
          past_due?: boolean
          price_amount_minor?: number | null
          price_id?: string | null
          status: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          teacher_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          cancel_at_period_end?: boolean
          course_id?: string | null
          course_slug?: string | null
          created_at?: string
          currency?: string | null
          current_period_end?: string | null
          id?: string
          interval?: string | null
          latest_invoice_id?: string | null
          offer_id?: string | null
          past_due?: boolean
          price_amount_minor?: number | null
          price_id?: string | null
          status?: string
          stripe_customer_id?: string | null
          stripe_subscription_id?: string | null
          teacher_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_subscriptions_course_slug_fkey"
            columns: ["course_slug"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "course_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      course_title_keys: {
        Row: {
          title_key: string
        }
        Insert: {
          title_key: string
        }
        Update: {
          title_key?: string
        }
        Relationships: []
      }
      courses: {
        Row: {
          categories: string[] | null
          category: string
          community_enabled: boolean
          cover_image_url: string | null
          created_at: string | null
          currency: string | null
          drip_interval_days: number | null
          drip_strategy: string | null
          enrollment_count: number | null
          featured: boolean | null
          featured_rank: number | null
          free_preview_lesson_id: string | null
          id: string
          installments_enabled: boolean | null
          installments_max: number | null
          learning_outcomes: string[] | null
          lesson_count: number
          members_cover_asset_id: string | null
          members_description: string | null
          members_subtitle: string | null
          members_theme: string | null
          members_title: string | null
          modules: Json
          owner_id: string
          payment_type: string | null
          platform_fee_bps: number | null
          price_amount_minor: number | null
          product_format: string
          rating_average: number | null
          rating_count: number | null
          rating_sum: number | null
          review_count: number | null
          review_note: string | null
          slug: string | null
          status: string
          stripe_connected_account_id: string | null
          stripe_subscription_price: Json | null
          summary: string
          title: string
          title_key: string | null
          trending_score: number | null
          updated_at: string | null
        }
        Insert: {
          categories?: string[] | null
          category: string
          community_enabled?: boolean
          cover_image_url?: string | null
          created_at?: string | null
          currency?: string | null
          drip_interval_days?: number | null
          drip_strategy?: string | null
          enrollment_count?: number | null
          featured?: boolean | null
          featured_rank?: number | null
          free_preview_lesson_id?: string | null
          id: string
          installments_enabled?: boolean | null
          installments_max?: number | null
          learning_outcomes?: string[] | null
          lesson_count?: number
          members_cover_asset_id?: string | null
          members_description?: string | null
          members_subtitle?: string | null
          members_theme?: string | null
          members_title?: string | null
          modules?: Json
          owner_id: string
          payment_type?: string | null
          platform_fee_bps?: number | null
          price_amount_minor?: number | null
          product_format?: string
          rating_average?: number | null
          rating_count?: number | null
          rating_sum?: number | null
          review_count?: number | null
          review_note?: string | null
          slug?: string | null
          status?: string
          stripe_connected_account_id?: string | null
          stripe_subscription_price?: Json | null
          summary: string
          title: string
          title_key?: string | null
          trending_score?: number | null
          updated_at?: string | null
        }
        Update: {
          categories?: string[] | null
          category?: string
          community_enabled?: boolean
          cover_image_url?: string | null
          created_at?: string | null
          currency?: string | null
          drip_interval_days?: number | null
          drip_strategy?: string | null
          enrollment_count?: number | null
          featured?: boolean | null
          featured_rank?: number | null
          free_preview_lesson_id?: string | null
          id?: string
          installments_enabled?: boolean | null
          installments_max?: number | null
          learning_outcomes?: string[] | null
          lesson_count?: number
          members_cover_asset_id?: string | null
          members_description?: string | null
          members_subtitle?: string | null
          members_theme?: string | null
          members_title?: string | null
          modules?: Json
          owner_id?: string
          payment_type?: string | null
          platform_fee_bps?: number | null
          price_amount_minor?: number | null
          product_format?: string
          rating_average?: number | null
          rating_count?: number | null
          rating_sum?: number | null
          review_count?: number | null
          review_note?: string | null
          slug?: string | null
          status?: string
          stripe_connected_account_id?: string | null
          stripe_subscription_price?: Json | null
          summary?: string
          title?: string
          title_key?: string | null
          trending_score?: number | null
          updated_at?: string | null
        }
        Relationships: []
      }
      creator_plan_trials: {
        Row: {
          created_at: string
          reminder_sent_at: string | null
          stripe_subscription_id: string
          trial_end: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          reminder_sent_at?: string | null
          stripe_subscription_id: string
          trial_end?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          reminder_sent_at?: string | null
          stripe_subscription_id?: string
          trial_end?: string | null
          user_id?: string
        }
        Relationships: []
      }
      creator_access_signals: {
        Row: {
          captured_at: string
          country: string | null
          creator_id: string
          network_asn: number | null
        }
        Insert: {
          captured_at?: string
          country?: string | null
          creator_id: string
          network_asn?: number | null
        }
        Update: {
          captured_at?: string
          country?: string | null
          creator_id?: string
          network_asn?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "creator_access_signals_creator_id_fkey"
            columns: ["creator_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      creator_verification_cases: {
        Row: {
          verification_kind: string
          document_path: string | null
          created_at: string
          creator_id: string
          evidence_links: Json
          id: string
          note: string | null
          profession: string
          registration_id: string
          registration_region: string
          registration_type: string
          review_note: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          updated_at: string
        }
        Insert: {
          verification_kind?: string
          document_path?: string | null
          created_at?: string
          creator_id: string
          evidence_links?: Json
          id?: string
          note?: string | null
          profession: string
          registration_id: string
          registration_region: string
          registration_type: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          verification_kind?: string
          document_path?: string | null
          created_at?: string
          creator_id?: string
          evidence_links?: Json
          id?: string
          note?: string | null
          profession?: string
          registration_id?: string
          registration_region?: string
          registration_type?: string
          review_note?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "creator_verification_cases_creator_id_fkey"
            columns: ["creator_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      // Added by hand for
      // supabase/migrations/20260820010000_course_landing_pages.sql — see the
      // note in Functions above.
      course_landings: {
        Row: {
          blocks: Json
          course_id: string
          template: string
          updated_at: string
        }
        Insert: {
          blocks?: Json
          course_id: string
          template?: string
          updated_at?: string
        }
        Update: {
          blocks?: Json
          course_id?: string
          template?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "course_landings_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: true
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      // Added by hand for supabase/migrations/20260820000000_custom_domains.sql
      // — see the note in Functions above.
      custom_domains: {
        Row: {
          created_at: string
          error_reason: string | null
          hostname: string
          id: string
          owner_uid: string
          status: string
          verification_name: string | null
          verification_value: string | null
          verified_at: string | null
        }
        Insert: {
          created_at?: string
          error_reason?: string | null
          hostname: string
          id?: string
          owner_uid: string
          status?: string
          verification_name?: string | null
          verification_value?: string | null
          verified_at?: string | null
        }
        Update: {
          created_at?: string
          error_reason?: string | null
          hostname?: string
          id?: string
          owner_uid?: string
          status?: string
          verification_name?: string | null
          verification_value?: string | null
          verified_at?: string | null
        }
        Relationships: []
      }
      public_domains: {
        Row: {
          hostname: string
          uid: string
          updated_at: string
        }
        Insert: {
          hostname: string
          uid: string
          updated_at?: string
        }
        Update: {
          hostname?: string
          uid?: string
          updated_at?: string
        }
        Relationships: []
      }
      enrollments: {
        Row: {
          creator_grant_id: string | null
          course_category: string
          course_id: string
          course_image: string
          course_slug: string
          course_title: string
          created_at: string
          id: string
          last_lesson_id: string | null
          max_progress_percent: number
          progress_percent: number
          source: string
          status: string
          subscription_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          creator_grant_id?: string | null
          course_category: string
          course_id: string
          course_image: string
          course_slug: string
          course_title: string
          created_at?: string
          id: string
          last_lesson_id?: string | null
          max_progress_percent?: number
          progress_percent?: number
          source: string
          status: string
          subscription_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          creator_grant_id?: string | null
          course_category?: string
          course_id?: string
          course_image?: string
          course_slug?: string
          course_title?: string
          created_at?: string
          id?: string
          last_lesson_id?: string | null
          max_progress_percent?: number
          progress_percent?: number
          source?: string
          status?: string
          subscription_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "enrollments_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      leaderboards: {
        Row: {
          entries: Json
          updated_at: string | null
          window: string
        }
        Insert: {
          entries: Json
          updated_at?: string | null
          window: string
        }
        Update: {
          entries?: Json
          updated_at?: string | null
          window?: string
        }
        Relationships: []
      }
      learning_path_items: {
        Row: {
          course_id: string
          id: string
          path_id: string
          position: number
        }
        Insert: {
          course_id: string
          id?: string
          path_id: string
          position?: number
        }
        Update: {
          course_id?: string
          id?: string
          path_id?: string
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "learning_path_items_path_id_fkey"
            columns: ["path_id"]
            isOneToOne: false
            referencedRelation: "learning_paths"
            referencedColumns: ["id"]
          },
        ]
      }
      learning_paths: {
        Row: {
          created_at: string
          description: string
          id: string
          position: number
          status: string
          title: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          description?: string
          id?: string
          position?: number
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          position?: number
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      lesson_comments: {
        Row: {
          author_id: string
          author_name: string
          body: string
          course_id: string
          created_at: string | null
          id: string
          lesson_id: string
          updated_at: string | null
        }
        Insert: {
          author_id: string
          author_name: string
          body: string
          course_id: string
          created_at?: string | null
          id?: string
          lesson_id: string
          updated_at?: string | null
        }
        Update: {
          author_id?: string
          author_name?: string
          body?: string
          course_id?: string
          created_at?: string | null
          id?: string
          lesson_id?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "lesson_comments_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      lesson_captions: {
        Row: {
          course_id: string
          language: string
          lesson_id: string
          owner_id: string
          published_at: string | null
          translated_from: string | null
          updated_at: string
          video_id: string
          vtt: string
        }
        Insert: {
          course_id: string
          language: string
          lesson_id: string
          owner_id: string
          published_at?: string | null
          translated_from?: string | null
          updated_at?: string
          video_id: string
          vtt: string
        }
        Update: {
          course_id?: string
          language?: string
          lesson_id?: string
          owner_id?: string
          published_at?: string | null
          translated_from?: string | null
          updated_at?: string
          video_id?: string
          vtt?: string
        }
        Relationships: [
          {
            foreignKeyName: "lesson_captions_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lesson_captions_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      lesson_progress: {
        Row: {
          completed_at: string
          enrollment_id: string
          lesson_id: string
          user_id: string
        }
        Insert: {
          completed_at?: string
          enrollment_id: string
          lesson_id: string
          user_id: string
        }
        Update: {
          completed_at?: string
          enrollment_id?: string
          lesson_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lesson_progress_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id"]
          },
        ]
      }
      lesson_quizzes: {
        Row: {
          course_id: string
          lesson_id: string
          owner_id: string
          questions: Json
          status: string
          updated_at: string
        }
        Insert: {
          course_id: string
          lesson_id: string
          owner_id: string
          questions: Json
          status?: string
          updated_at?: string
        }
        Update: {
          course_id?: string
          lesson_id?: string
          owner_id?: string
          questions?: Json
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "lesson_quizzes_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "lesson_quizzes_owner_id_fkey"
            columns: ["owner_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      lesson_playback: {
        Row: {
          duration_seconds: number | null
          enrollment_id: string
          last_seen_at: string
          lesson_id: string
          opened_at: string
          position_seconds: number
          user_id: string
        }
        Insert: {
          duration_seconds?: number | null
          enrollment_id: string
          last_seen_at?: string
          lesson_id: string
          opened_at?: string
          position_seconds?: number
          user_id: string
        }
        Update: {
          duration_seconds?: number | null
          enrollment_id?: string
          last_seen_at?: string
          lesson_id?: string
          opened_at?: string
          position_seconds?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "lesson_playback_enrollment_id_fkey"
            columns: ["enrollment_id"]
            isOneToOne: false
            referencedRelation: "enrollments"
            referencedColumns: ["id"]
          },
        ]
      }
      // Added by hand for supabase/migrations/20261016030000_area_de_membros.sql.
      // Writes go only through save_my_member_area(_products); no insert grant.
      member_area_products: {
        Row: {
          area_id: string
          course_id: string
          position: number
          visible: boolean
        }
        Insert: {
          area_id: string
          course_id: string
          position: number
          visible?: boolean
        }
        Update: {
          area_id?: string
          course_id?: string
          position?: number
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "member_area_products_area_id_fkey"
            columns: ["area_id"]
            isOneToOne: false
            referencedRelation: "member_areas"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "member_area_products_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: true
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
        ]
      }
      member_areas: {
        Row: {
          community_course_id: string | null
          cover_path: string | null
          created_at: string
          id: string
          name: string | null
          owner_id: string
          slug: string | null
          theme: string
          updated_at: string
          welcome_text: string | null
        }
        Insert: {
          community_course_id?: string | null
          cover_path?: string | null
          created_at?: string
          id?: string
          name?: string | null
          owner_id: string
          slug?: string | null
          theme?: string
          updated_at?: string
          welcome_text?: string | null
        }
        Update: {
          community_course_id?: string | null
          cover_path?: string | null
          created_at?: string
          id?: string
          name?: string | null
          owner_id?: string
          slug?: string | null
          theme?: string
          updated_at?: string
          welcome_text?: string | null
        }
        Relationships: []
      }
      member_stats: {
        Row: {
          display_name: string
          level: number
          points: number
          total_likes_received: number
          uid: string
          updated_at: string | null
        }
        Insert: {
          display_name?: string
          level?: number
          points?: number
          total_likes_received?: number
          uid: string
          updated_at?: string | null
        }
        Update: {
          display_name?: string
          level?: number
          points?: number
          total_likes_received?: number
          uid?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "member_stats_uid_fkey"
            columns: ["uid"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      notifications: {
        Row: {
          actor_name: string | null
          body: string
          created_at: string | null
          emailed_at: string | null
          link: string | null
          notification_id: string
          params: Json | null
          read: boolean
          title: string
          type: string
          user_id: string
        }
        Insert: {
          actor_name?: string | null
          body: string
          created_at?: string | null
          emailed_at?: string | null
          link?: string | null
          notification_id: string
          params?: Json | null
          read?: boolean
          title: string
          type: string
          user_id: string
        }
        Update: {
          actor_name?: string | null
          body?: string
          created_at?: string | null
          emailed_at?: string | null
          link?: string | null
          notification_id?: string
          params?: Json | null
          read?: boolean
          title?: string
          type?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      orders: {
        Row: {
          amount_minor: number
          checkout_session_id: string | null
          coupon_code: string | null
          course_id: string | null
          course_slug: string | null
          course_title: string | null
          created_at: string
          currency: string
          discount_minor: number
          id: string
          last_decline_at: string | null
          last_decline_code: string | null
          latest_transfer_reversal_at: string | null
          latest_transfer_reversal_id: string | null
          offer_id: string | null
          paid_at: string | null
          payment_intent_id: string | null
          payout_model: string | null
          platform_fee_bps: number | null
          platform_fee_fixed_minor: number
          price_id: string | null
          provider: string | null
          receipt_url: string | null
          refund_request_id: string | null
          refund_requested_at: string | null
          refunded_amount_minor: number
          status: string
          teacher_id: string | null
          teacher_stripe_connected_account_id: string | null
          transfer_reversed_amount_minor: number
          updated_at: string
          user_id: string
        }
        Insert: {
          amount_minor: number
          checkout_session_id?: string | null
          coupon_code?: string | null
          course_id?: string | null
          course_slug?: string | null
          course_title?: string | null
          created_at?: string
          currency: string
          discount_minor?: number
          id: string
          last_decline_at?: string | null
          last_decline_code?: string | null
          latest_transfer_reversal_at?: string | null
          latest_transfer_reversal_id?: string | null
          offer_id?: string | null
          paid_at?: string | null
          payment_intent_id?: string | null
          payout_model?: string | null
          platform_fee_bps?: number | null
          platform_fee_fixed_minor?: number
          price_id?: string | null
          provider?: string | null
          receipt_url?: string | null
          refund_request_id?: string | null
          refund_requested_at?: string | null
          refunded_amount_minor?: number
          status: string
          teacher_id?: string | null
          teacher_stripe_connected_account_id?: string | null
          transfer_reversed_amount_minor?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_minor?: number
          checkout_session_id?: string | null
          coupon_code?: string | null
          course_id?: string | null
          course_slug?: string | null
          course_title?: string | null
          created_at?: string
          currency?: string
          discount_minor?: number
          id?: string
          last_decline_at?: string | null
          last_decline_code?: string | null
          latest_transfer_reversal_at?: string | null
          latest_transfer_reversal_id?: string | null
          offer_id?: string | null
          paid_at?: string | null
          payment_intent_id?: string | null
          payout_model?: string | null
          platform_fee_bps?: number | null
          platform_fee_fixed_minor?: number
          price_id?: string | null
          provider?: string | null
          receipt_url?: string | null
          refund_request_id?: string | null
          refund_requested_at?: string | null
          refunded_amount_minor?: number
          status?: string
          teacher_id?: string | null
          teacher_stripe_connected_account_id?: string | null
          transfer_reversed_amount_minor?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_course_id_fkey"
            columns: ["course_id"]
            isOneToOne: false
            referencedRelation: "courses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      payments: {
        Row: {
          amount_minor: number
          course_id: string | null
          created_at: string
          currency: string
          id: string
          order_id: string
          provider: string | null
          provider_payment_id: string | null
          receipt_url: string | null
          refunded_amount_minor: number
          refunded_at: string | null
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          amount_minor: number
          course_id?: string | null
          created_at?: string
          currency: string
          id: string
          order_id: string
          provider?: string | null
          provider_payment_id?: string | null
          receipt_url?: string | null
          refunded_amount_minor?: number
          refunded_at?: string | null
          status: string
          updated_at?: string
          user_id: string
        }
        Update: {
          amount_minor?: number
          course_id?: string | null
          created_at?: string
          currency?: string
          id?: string
          order_id?: string
          provider?: string | null
          provider_payment_id?: string | null
          receipt_url?: string | null
          refunded_amount_minor?: number
          refunded_at?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payments_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      payout_ledger: {
        Row: {
          amount_minor: number
          course_id: string | null
          created_at: string
          currency: string
          gross_amount_minor: number
          id: string
          invoice_id: string | null
          kind: string | null
          latest_transfer_reversal_at: string | null
          latest_transfer_reversal_id: string | null
          net_amount_minor: number
          order_id: string | null
          payment_id: string | null
          payment_id_is_payment_intent: boolean
          planned_transfer_amount_minor: number | null
          platform_fee_bps: number | null
          platform_fee_minor: number
          refund_reversal_claims: Json
          refunded_amount_minor: number
          refunded_at: string | null
          release_at: string | null
          skillset_fee_minor: number
          status: string
          stripe_fee_minor: number
          subscription_id: string | null
          teacher_id: string
          teacher_stripe_connected_account_id: string | null
          transfer_amount_minor: number | null
          transfer_id: string | null
          transfer_reversed_amount_minor: number
          updated_at: string
        }
        Insert: {
          amount_minor: number
          course_id?: string | null
          created_at?: string
          currency: string
          gross_amount_minor?: number
          id: string
          invoice_id?: string | null
          kind?: string | null
          latest_transfer_reversal_at?: string | null
          latest_transfer_reversal_id?: string | null
          net_amount_minor?: number
          order_id?: string | null
          payment_id?: string | null
          payment_id_is_payment_intent?: boolean
          planned_transfer_amount_minor?: number | null
          platform_fee_bps?: number | null
          platform_fee_minor?: number
          refund_reversal_claims?: Json
          refunded_amount_minor?: number
          refunded_at?: string | null
          release_at?: string | null
          skillset_fee_minor?: number
          status: string
          stripe_fee_minor?: number
          subscription_id?: string | null
          teacher_id: string
          teacher_stripe_connected_account_id?: string | null
          transfer_amount_minor?: number | null
          transfer_id?: string | null
          transfer_reversed_amount_minor?: number
          updated_at?: string
        }
        Update: {
          amount_minor?: number
          course_id?: string | null
          created_at?: string
          currency?: string
          gross_amount_minor?: number
          id?: string
          invoice_id?: string | null
          kind?: string | null
          latest_transfer_reversal_at?: string | null
          latest_transfer_reversal_id?: string | null
          net_amount_minor?: number
          order_id?: string | null
          payment_id?: string | null
          payment_id_is_payment_intent?: boolean
          planned_transfer_amount_minor?: number | null
          platform_fee_bps?: number | null
          platform_fee_minor?: number
          refund_reversal_claims?: Json
          refunded_amount_minor?: number
          refunded_at?: string | null
          release_at?: string | null
          skillset_fee_minor?: number
          status?: string
          stripe_fee_minor?: number
          subscription_id?: string | null
          teacher_id?: string
          teacher_stripe_connected_account_id?: string | null
          transfer_amount_minor?: number | null
          transfer_id?: string | null
          transfer_reversed_amount_minor?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payout_ledger_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payout_ledger_teacher_id_fkey"
            columns: ["teacher_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      plan_grants: {
        Row: {
          granted_at: string
          plan_id: string
          reason: string
          uid: string
        }
        Insert: {
          granted_at?: string
          plan_id: string
          reason: string
          uid: string
        }
        Update: {
          granted_at?: string
          plan_id?: string
          reason?: string
          uid?: string
        }
        Relationships: []
      }
      platform_config: {
        Row: {
          doc_id: string
          payout_release_delay_days: number | null
        }
        Insert: {
          doc_id: string
          payout_release_delay_days?: number | null
        }
        Update: {
          doc_id?: string
          payout_release_delay_days?: number | null
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          key: string
          updated_at: string
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          value: Json
        }
        Update: {
          key?: string
          updated_at?: string
          value?: Json
        }
        Relationships: []
      }
      points_events: {
        Row: {
          created_at: string
          delta: number
          id: string
          kind: string
          liker_id: string
          post_id: string
          uid: string
        }
        Insert: {
          created_at?: string
          delta: number
          id: string
          kind: string
          liker_id: string
          post_id: string
          uid: string
        }
        Update: {
          created_at?: string
          delta?: number
          id?: string
          kind?: string
          liker_id?: string
          post_id?: string
          uid?: string
        }
        Relationships: []
      }
      processed_stripe_events: {
        Row: {
          attempts: number
          claimed_at: string | null
          failed_at: string | null
          last_error: string | null
          processed_at: string
          status: string
          stripe_event_id: string
        }
        Insert: {
          attempts?: number
          claimed_at?: string | null
          failed_at?: string | null
          last_error?: string | null
          processed_at?: string
          status?: string
          stripe_event_id: string
        }
        Update: {
          attempts?: number
          claimed_at?: string | null
          failed_at?: string | null
          last_error?: string | null
          processed_at?: string
          status?: string
          stripe_event_id?: string
        }
        Relationships: []
      }
      product_offers: {
        Row: {
          active: boolean
          course_id: string
          created_at: string
          id: string
          is_default: boolean
          name: string
          public_code: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          course_id: string
          created_at?: string
          id: string
          is_default?: boolean
          name: string
          public_code?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          course_id?: string
          created_at?: string
          id?: string
          is_default?: boolean
          name?: string
          public_code?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      product_prices: {
        Row: {
          active: boolean
          amount_minor: number
          created_at: string
          currency: string
          id: string
          offer_id: string
          payment_type: string
          stripe_price_id: string | null
          updated_at: string
        }
        Insert: {
          active?: boolean
          amount_minor: number
          created_at?: string
          currency?: string
          id: string
          offer_id: string
          payment_type?: string
          stripe_price_id?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          amount_minor?: number
          created_at?: string
          currency?: string
          id?: string
          offer_id?: string
          payment_type?: string
          stripe_price_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "product_prices_offer_id_fkey"
            columns: ["offer_id"]
            isOneToOne: false
            referencedRelation: "product_offers"
            referencedColumns: ["id"]
          },
        ]
      }
      public_profiles: {
        Row: {
          bio: string | null
          credentials: Json | null
          display_name: string | null
          photo_url: string | null
          storefront: Json | null
          uid: string
          updated_at: string | null
          username: string | null
          verification_kind: string | null
          verified_at: string | null
          verified_professional: boolean
        }
        Insert: {
          bio?: string | null
          credentials?: Json | null
          display_name?: string | null
          photo_url?: string | null
          storefront?: Json | null
          uid: string
          updated_at?: string | null
          username?: string | null
          verification_kind?: string | null
          verified_at?: string | null
          verified_professional?: boolean
        }
        Update: {
          bio?: string | null
          credentials?: Json | null
          display_name?: string | null
          photo_url?: string | null
          storefront?: Json | null
          uid?: string
          updated_at?: string | null
          username?: string | null
          verification_kind?: string | null
          verified_at?: string | null
          verified_professional?: boolean
        }
        Relationships: []
      }
      rate_limits: {
        Row: {
          count: number
          key: string
          updated_at: string
          window_started_at: string
        }
        Insert: {
          count: number
          key: string
          updated_at: string
          window_started_at: string
        }
        Update: {
          count?: number
          key?: string
          updated_at?: string
          window_started_at?: string
        }
        Relationships: []
      }
      subscriptions: {
        Row: {
          cancel_at_period_end: boolean
          created_at: string
          current_period_end: string | null
          current_period_start: string | null
          cycle: string | null
          id: string
          past_due: boolean
          past_due_since: string | null
          plan_id: string | null
          status: string
          stripe_customer_id: string | null
          stripe_price_id: string | null
          stripe_subscription_id: string | null
          trial_end: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          cancel_at_period_end?: boolean
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          cycle?: string | null
          id: string
          past_due?: boolean
          past_due_since?: string | null
          plan_id?: string | null
          status: string
          stripe_customer_id?: string | null
          stripe_price_id?: string | null
          stripe_subscription_id?: string | null
          trial_end?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          cancel_at_period_end?: boolean
          created_at?: string
          current_period_end?: string | null
          current_period_start?: string | null
          cycle?: string | null
          id?: string
          past_due?: boolean
          past_due_since?: string | null
          plan_id?: string | null
          status?: string
          stripe_customer_id?: string | null
          stripe_price_id?: string | null
          stripe_subscription_id?: string | null
          trial_end?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["uid"]
          },
        ]
      }
      support_tickets: {
        Row: {
          admin_response: string | null
          category: string
          created_at: string | null
          id: string
          message: string
          responded_at: string | null
          responded_by: string | null
          status: string
          subject: string
          updated_at: string | null
          user_email: string | null
          user_id: string
          user_name: string | null
        }
        Insert: {
          admin_response?: string | null
          category: string
          created_at?: string | null
          id?: string
          message: string
          responded_at?: string | null
          responded_by?: string | null
          status?: string
          subject: string
          updated_at?: string | null
          user_email?: string | null
          user_id: string
          user_name?: string | null
        }
        Update: {
          admin_response?: string | null
          category?: string
          created_at?: string | null
          id?: string
          message?: string
          responded_at?: string | null
          responded_by?: string | null
          status?: string
          subject?: string
          updated_at?: string | null
          user_email?: string | null
          user_id?: string
          user_name?: string | null
        }
        Relationships: []
      }
      users: {
        Row: {
          activation_fee_paid_at: string | null
          bio: string | null
          created_at: string
          creator_verification_status: string
          credentials: Json | null
          current_plan_id: string | null
          display_name: string | null
          email: string | null
          goals: Json | null
          last_login_at: string
          marketing_consent: boolean | null
          onboarding_answers: Json | null
          onboarding_completed: boolean
          onboarding_completed_at: string | null
          onboarding_path: string | null
          phone_number: string | null
          photo_url: string | null
          preferences: Json | null
          privacy_accepted_at: string | null
          privacy_version: string | null
          roles: Json
          storefront: Json | null
          stripe_connect_charges_enabled: boolean | null
          stripe_connect_country: string | null
          stripe_connect_payouts_enabled: boolean | null
          stripe_connect_status: string | null
          stripe_connect_updated_at: string | null
          stripe_connected_account_id: string | null
          stripe_customer_id: string | null
          teacher_signature_url: string | null
          teacher_terms_accepted_at: string | null
          teacher_terms_version: string | null
          terms_accepted_at: string | null
          terms_version: string | null
          timezone: string | null
          uid: string
          updated_at: string
          username: string | null
        }
        Insert: {
          activation_fee_paid_at?: string | null
          bio?: string | null
          created_at?: string
          creator_verification_status?: string
          credentials?: Json | null
          current_plan_id?: string | null
          display_name?: string | null
          email?: string | null
          goals?: Json | null
          last_login_at?: string
          marketing_consent?: boolean | null
          onboarding_answers?: Json | null
          onboarding_completed?: boolean
          onboarding_completed_at?: string | null
          onboarding_path?: string | null
          phone_number?: string | null
          photo_url?: string | null
          preferences?: Json | null
          privacy_accepted_at?: string | null
          privacy_version?: string | null
          roles?: Json
          storefront?: Json | null
          stripe_connect_charges_enabled?: boolean | null
          stripe_connect_country?: string | null
          stripe_connect_payouts_enabled?: boolean | null
          stripe_connect_status?: string | null
          stripe_connect_updated_at?: string | null
          stripe_connected_account_id?: string | null
          stripe_customer_id?: string | null
          teacher_signature_url?: string | null
          teacher_terms_accepted_at?: string | null
          teacher_terms_version?: string | null
          terms_accepted_at?: string | null
          terms_version?: string | null
          timezone?: string | null
          uid: string
          updated_at?: string
          username?: string | null
        }
        Update: {
          activation_fee_paid_at?: string | null
          bio?: string | null
          created_at?: string
          creator_verification_status?: string
          credentials?: Json | null
          current_plan_id?: string | null
          display_name?: string | null
          email?: string | null
          goals?: Json | null
          last_login_at?: string
          marketing_consent?: boolean | null
          onboarding_answers?: Json | null
          onboarding_completed?: boolean
          onboarding_completed_at?: string | null
          onboarding_path?: string | null
          phone_number?: string | null
          photo_url?: string | null
          preferences?: Json | null
          privacy_accepted_at?: string | null
          privacy_version?: string | null
          roles?: Json
          storefront?: Json | null
          stripe_connect_charges_enabled?: boolean | null
          stripe_connect_country?: string | null
          stripe_connect_payouts_enabled?: boolean | null
          stripe_connect_status?: string | null
          stripe_connect_updated_at?: string | null
          stripe_connected_account_id?: string | null
          stripe_customer_id?: string | null
          teacher_signature_url?: string | null
          teacher_terms_accepted_at?: string | null
          teacher_terms_version?: string | null
          terms_accepted_at?: string | null
          terms_version?: string | null
          timezone?: string | null
          uid?: string
          updated_at?: string
          username?: string | null
        }
        Relationships: []
      }
      wishlists: {
        Row: {
          course_id: string
          course_slug: string
          created_at: string | null
          id: string
          updated_at: string | null
          user_id: string
        }
        Insert: {
          course_id: string
          course_slug: string
          created_at?: string | null
          id: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          course_id?: string
          course_slug?: string
          created_at?: string | null
          id?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      claim_notification_digests: {
        Args: { p_limit: number }
        Returns: {
          user_id: string
          email: string
          locale: string | null
          notification_ids: string[]
          notification_count: number
        }[]
      }
      ai_video_seconds_limit_for_plan: { Args: { p_plan_id: string }; Returns: number }
      ai_video_usage: {
        Args: { p_uid: string }
        Returns: { used_seconds: number; limit_seconds: number }[]
      }
      claim_ai_video_seconds: {
        Args: { p_uid: string; p_course_id: string; p_lesson_id: string; p_seconds: number }
        Returns: { usage_id: number | null; used_seconds: number; limit_seconds: number }[]
      }
      claim_welcome_tour: {
        Args: { p_uid: string; p_surface: string }
        Returns: boolean
      }
      admin_create_platform_invite: {
        Args: { p_email: string; p_access_level: string; p_waive_activation?: boolean }
        Returns: Json
      }
      admin_list_platform_invites: { Args: Record<PropertyKey, never>; Returns: Json }
      admin_revoke_platform_invite: { Args: { p_invite_id: string }; Returns: undefined }
      get_my_platform_invite: { Args: { p_invite_id: string }; Returns: Json }
      accept_platform_invite: { Args: { p_invite_id: string }; Returns: Json }
      admin_set_activation_waiver: { Args: { p_target_uid: string; p_waived: boolean }; Returns: Json }
      finalize_creator_activation_waiver: { Args: { p_target_uid: string; p_revision: string }; Returns: boolean }
      has_creator_activation_waiver: { Args: Record<PropertyKey, never>; Returns: boolean }
      save_advisor_turn: {
        Args: { p_conversation_id: string | null; p_title: string; p_question: string; p_reply: string }
        Returns: string
      }
      fulfill_paid_course_access: {
        Args: { p_user_id: string; p_course_id: string; p_source: string; p_subscription_id?: string }
        Returns: undefined
      }
      grant_course_access: {
        Args: { p_course_id: string; p_email: string }
        Returns: Database["public"]["Tables"]["course_access_grants"]["Row"]
      }
      claim_my_course_grants: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      revoke_course_access: {
        Args: { p_grant_id: string }
        Returns: Database["public"]["Tables"]["course_access_grants"]["Row"]
      }
      // Added by hand for
      // supabase/migrations/20260820010000_course_landing_pages.sql. This file
      // is normally generated by `supabase gen types`, which needs the migration
      // applied to a live project first. Regenerating after that deploy
      // reproduces these entries and this comment can go.
      landing_block_limit_for_plan: { Args: { p_plan_id: string }; Returns: number }
      landing_template_allowed: {
        Args: { p_plan_id: string; p_template: string }
        Returns: boolean
      }
      save_own_course_landing: {
        Args: { p_blocks: Json; p_course_id: string; p_template: string }
        Returns: undefined
      }
      // Added by hand for supabase/migrations/20261016030000_area_de_membros.sql.
      // 20261113230000_tres_areas_no_pro.sql (hand-added until the next regen):
      // p_area_id/p_slug omitted = the main area.
      get_member_area_home: { Args: { p_area_ref: string; p_slug?: string }; Returns: Json }
      save_my_member_area: {
        Args: { p_cover_path: string; p_name: string; p_theme: string; p_welcome_text: string; p_area_id?: string }
        Returns: undefined
      }
      save_my_member_area_products: { Args: { p_items: Json; p_area_id?: string }; Returns: undefined }
      create_my_member_area: { Args: { p_name: string; p_slug: string }; Returns: string }
      delete_my_member_area: { Args: { p_area_id: string }; Returns: undefined }
      get_member_area_slugs: {
        Args: { p_course_ids: string[] }
        Returns: { course_id: string; name: string | null; slug: string }[]
      }
      member_area_limit_for_plan: { Args: { p_plan_id: string }; Returns: number }
      // 20261113020000_comunidade_da_area.sql (hand-added until the next regen).
      set_my_member_area_community: { Args: { p_course_id: string; p_area_id?: string }; Returns: undefined }
      get_member_area_community: { Args: { p_area_ref: string; p_slug?: string }; Returns: Json }
      has_community_access: { Args: { p_slug: string }; Returns: boolean }
      has_member_area_community_access: { Args: { p_slug: string }; Returns: boolean }
      // Added by hand for supabase/migrations/20260820000000_custom_domains.sql.
      // This file is normally generated by `supabase gen types`, which needs the
      // migration applied to a live project first. Regenerating after that
      // deploy reproduces these five entries and this comment can go.
      claim_custom_domain: { Args: { p_hostname: string }; Returns: string }
      custom_domain_limit_for_plan: { Args: { p_plan_id: string }; Returns: number }
      get_my_custom_domain_quota: {
        Args: Record<PropertyKey, never>
        Returns: { limit: number; used: number }[]
      }
      release_own_custom_domain: { Args: { p_id: string }; Returns: string }
      sync_own_custom_domain: {
        Args: {
          p_error_reason?: string | null
          p_id: string
          p_status: string
          p_verification_name?: string | null
          p_verification_value?: string | null
        }
        Returns: undefined
      }
      sync_custom_domain_status: {
        Args: {
          p_error_reason?: string | null
          p_id: string
          p_owner_uid: string
          p_status: string
          p_verification_name?: string | null
          p_verification_value?: string | null
        }
        Returns: undefined
      }
      admin_list_platform_users: {
        Args: { p_limit?: number; p_search?: string }
        Returns: {
          created_at: string
          creator_verification_status: string
          display_name: string
          email: string
          roles: Json
          uid: string
        }[]
      }
      admin_search_users: {
        Args: {
          p_limit?: number
          p_offset?: number
          p_role?: string
          p_search?: string
          p_status?: string
        }
        Returns: {
          blocked: boolean
          created_at: string
          display_name: string
          email: string
          last_sign_in_at: string
          roles: Json
          suspended: boolean
          total_count: number
          uid: string
        }[]
      }
      admin_get_user_dossier: { Args: { p_uid: string }; Returns: Json }
      admin_set_user_roles: {
        Args: { p_roles: Json; p_target_uid: string }
        Returns: Json
      }
      account_session_allowed: { Args: Record<PropertyKey, never>; Returns: boolean }
      session_is_strong: { Args: Record<PropertyKey, never>; Returns: boolean }
      admin_get_account_control: { Args: { p_target_uid: string }; Returns: Json }
      admin_set_account_control: {
        Args: { p_target_uid: string; p_action: string; p_reason: string }
        Returns: Json
      }
      assert_course_owner: { Args: { p_course_id: string }; Returns: string }
      claim_checkout_lock: {
        Args: {
          p_claim_grace_ms: number
          p_course_id: string
          p_now: string
          p_order_id: string
          p_session_ttl_ms: number
          p_user_id: string
        }
        Returns: {
          action: string
          checkout_url: string
        }[]
      }
      claim_payout_transfer_reversal: {
        Args: {
          p_claim_key: string
          p_ledger_id: string
          p_target_amount_minor: number
        }
        Returns: Json
      }
      close_unpaid_course_order: {
        Args: {
          p_connected_account_id: string | null
          p_order_id: string
          p_session_id: string
          p_status: string
        }
        Returns: string
      }
      complete_payout_transfer_reversal: {
        Args: {
          p_claim_key: string
          p_ledger_id: string
          p_reversal_id: string
        }
        Returns: Json
      }
      course_owner_can_sell: { Args: { p_owner_uid: string }; Returns: boolean }
      creator_plan_required: { Args: Record<PropertyKey, never>; Returns: boolean }
      creator_has_current_plan: { Args: { p_uid: string }; Returns: boolean }
      course_title_key: { Args: { p_title: string }; Returns: string }
      create_course_coupon: {
        Args: {
          p_code: string
          p_course_id: string
          p_expires_at?: string
          p_max_redemptions: number | null
          p_percent_off: number
        }
        Returns: Json
      }
      create_free_course_enrollment: {
        Args: { p_course_id: string }
        Returns: string
      }
      create_product_offer_atomic: {
        Args: {
          p_amount_minor: number
          p_course_id: string
          p_currency: string
          p_is_default: boolean
          p_name: string
          p_offer_id: string
          p_owner_id: string
          p_payment_type: string
          p_price_id: string
          p_public_code?: string
        }
        Returns: Json
      }
      create_teacher_course_draft:
        | {
            Args: {
              p_categories: string[]
              p_category: string
              p_payment_type: string
              p_summary: string
              p_title: string
            }
            Returns: string
          }
        | {
            Args: {
              p_categories: string[]
              p_category: string
              p_community_enabled: boolean
              p_payment_type: string
              p_summary: string
              p_title: string
            }
            Returns: string
          }
        | {
            Args: {
              p_categories: string[]
              p_category: string
              p_community_enabled: boolean
              p_lesson_title: string
              p_module_title: string
              p_payment_type: string
              p_product_format: string
              p_summary: string
              p_title: string
            }
            Returns: string
          }
      creator_activation_blocked: {
        Args: { p_uid?: string } | never
        Returns: boolean
      }
      course_cleanup_video_deletable: {
        Args: { p_course_id: string; p_video_id: string }
        Returns: boolean
      }
      course_storage_objects_for_cleanup: {
        Args: { p_course_id: string }
        Returns: {
          in_use: boolean
          object_bucket: string
          object_name: string
        }[]
      }
      delete_course_as_admin: { Args: { p_course_id: string }; Returns: Json }
      delete_course_coupon: { Args: { p_coupon_id: string }; Returns: Json }
      delete_or_archive_own_course: {
        Args: { p_course_id: string }
        Returns: Json
      }
      delete_teacher_course_draft: {
        Args: { p_course_id: string }
        Returns: Json
      }
      enforce_rate_limit: {
        Args: { p_key: string; p_limit: number; p_window_ms: number }
        Returns: undefined
      }
      featured_slots_for_plan: { Args: { p_plan_id: string }; Returns: number }
      finalize_course_coupon_reservation: {
        Args: { p_order_id: string }
        Returns: undefined
      }
      find_auth_user_id_by_email: {
        Args: { p_email: string }
        Returns: string
      }
      get_my_course_students: {
        Args: never
        Returns: {
          course_id: string
          course_title: string
          display_name: string
          email: string
          enrolled_at: string
          enrollment_id: string
          last_seen_at: string | null
          photo_url: string
          progress_percent: number
          source: string
          status: string
          uid: string
        }[]
      }
      get_live_event_session: {
        Args: { p_course_id: string }
        Returns: {
          starts_at: string
          timezone: string | null
        }[]
      }
      get_my_course_lesson_funnel: {
        Args: never
        Returns: {
          course_id: string
          last_activity_at: string | null
          lesson_id: string
          students_completed: number
          students_opened: number
        }[]
      }
      get_my_subscriber_profiles: {
        Args: never
        Returns: {
          display_name: string
          photo_url: string
          uid: string
        }[]
      }
      guest_buyer_account_blocked: {
        Args: { p_uid: string }
        Returns: boolean
      }
      has_enrollment_for_course_slug: {
        Args: { p_slug: string }
        Returns: boolean
      }
      is_admin: { Args: never; Returns: boolean }
      is_disposable_email: { Args: { p_email: string }; Returns: boolean }
      is_moderator: { Args: never; Returns: boolean }
      is_ops: { Args: never; Returns: boolean }
      replace_disposable_email_domains: {
        Args: { p_domains: string[] }
        Returns: number
      }
      is_service_role: { Args: never; Returns: boolean }
      is_support: { Args: never; Returns: boolean }
      is_target_author: {
        Args: { p_post_id: string; p_target_type: string }
        Returns: boolean
      }
      is_teacher: { Args: never; Returns: boolean }
      issue_skillset_certificate: {
        Args: { p_enrollment_id: string; p_full_name: string }
        Returns: string
      }
      list_my_courses_being_deleted: {
        Args: never
        Returns: {
          course_id: string
          requested_at: string
          title: string
        }[]
      }
      log_audit_event: {
        Args: {
          p_action: string
          p_actor_email: string
          p_actor_id: string
          p_metadata?: Json
          p_summary: string
          p_target_id: string
          p_target_type: string
        }
        Returns: undefined
      }
      match_advisor_documents: {
        Args: {
          match_count: number
          match_threshold: number
          query_embedding: string
        }
        Returns: {
          content: string
          similarity: number
        }[]
      }
      platform_fee_bps_for_plan: { Args: { p_plan: string }; Returns: number }
      public_storefront_projection: {
        Args: { p_plan_id: string; p_storefront: Json }
        Returns: Json
      }
      publish_teacher_course: { Args: { p_course_id: string }; Returns: Json }
      recompute_course_trending_scores: { Args: never; Returns: undefined }
      record_lesson_playback: {
        Args: {
          p_enrollment_id: string
          p_lesson_id: string
          p_position_seconds?: number | null
          p_duration_seconds?: number | null
        }
        Returns: Json
      }
      record_lesson_progress: {
        Args: {
          p_completed: boolean
          p_enrollment_id: string
          p_lesson_id: string
        }
        Returns: Json
      }
      release_course_coupon_reservation: {
        Args: { p_order_id: string }
        Returns: undefined
      }
      request_account_action: { Args: { p_type: string }; Returns: string }
      reserve_course_coupon: {
        Args: {
          p_coupon_id: string
          p_expires_at: string
          p_order_id: string
          p_user_id: string
        }
        Returns: undefined
      }
      review_creator_verification: {
        Args: { p_case_id: string; p_review_note?: string; p_status: string }
        Returns: Json
      }
      send_course_message: {
        Args: { p_body: string; p_course_id: string; p_student_id: string }
        Returns: Json
      }
      set_course_coupon_active: {
        Args: { p_active: boolean; p_coupon_id: string }
        Returns: Json
      }
      set_default_product_offer: {
        Args: { p_course_id: string; p_offer_id: string }
        Returns: undefined
      }
      set_own_course_featured: {
        Args: { p_course_id: string; p_featured: boolean }
        Returns: Json
      }
      settle_paid_course_order: {
        Args: {
          p_connected_account_id: string | null
          p_order_id: string
          p_payment_intent_id: string
          p_receipt_url: string | null
          p_session_id: string
        }
        Returns: string
      }
      submit_course_review: {
        Args: { p_body: string; p_course_id: string; p_rating: number }
        Returns: Json
      }
      submit_professional_badge: {
        Args: {
          p_kind: string
          p_profession: string
          p_registration_id?: string
          p_registration_region?: string
          p_evidence_links?: Json
          p_document_path?: string
          p_note?: string
        }
        Returns: Json
      }
      submit_creator_verification: {
        Args: {
          p_evidence_links?: Json
          p_note?: string
          p_profession: string
          p_registration_id: string
          p_registration_region: string
          p_registration_type: string
        }
        Returns: Json
      }
      submit_teacher_course_for_review: {
        Args: { p_course_id: string }
        Returns: Json
      }
      update_teacher_course_builder: {
        Args: { p_course_id: string; p_payload: Json }
        Returns: Json
      }
      upsert_course_commerce_settings: {
        Args: {
          p_course_id: string
          p_tax_collection: boolean
          p_tax_regions: Json
          p_tax_registration_id?: string
        }
        Returns: Json
      }
      verify_skillset_certificate: {
        Args: { p_code: string; p_rate_key?: string }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
