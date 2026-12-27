package com.readplace.android.app

import android.content.res.Resources
import com.readplace.android.R
import com.readplace.android.core.TranslationKey
import com.readplace.android.core.Translations

class ResourceTranslations(private val resources: Resources) : Translations {
	override fun text(key: TranslationKey, vararg args: String): String =
		resources.getString(idOf(key), *args)

	private fun idOf(key: TranslationKey): Int =
		when (key) {
			TranslationKey.ERROR_SIGN_IN_FALLBACK -> R.string.error_sign_in_fallback
			TranslationKey.AGE_REFUSED_UNDER_13 -> R.string.age_refused_under_13
			TranslationKey.AGE_REFUSED_PARENTAL_APPROVAL -> R.string.age_refused_parental_approval
			TranslationKey.WEB_DIALOG_CANCEL -> R.string.web_dialog_cancel
			TranslationKey.WEB_DIALOG_OK -> R.string.web_dialog_ok
			TranslationKey.SHARE_DROP_TITLE_TICKED -> R.string.share_drop_title_ticked
			TranslationKey.SHARE_DROP_TITLE_UNTICKED -> R.string.share_drop_title_unticked
			TranslationKey.SHARE_DROP_EXPLANATION_LOCKED -> R.string.share_drop_explanation_locked
			TranslationKey.OFFLINE_EMPTY_LIST -> R.string.offline_empty_list
			TranslationKey.LOGIN_FALLBACK_SLOGAN -> R.string.login_fallback_slogan
			TranslationKey.ERROR_AUTH_SIGN_IN_PAGE_DID_NOT_OPEN -> R.string.error_auth_sign_in_page_did_not_open
			TranslationKey.ARTICLE_ESTIMATE_ALMOST_THERE -> R.string.article_estimate_almost_there
			TranslationKey.ARTICLE_SAVED_OFFLINE -> R.string.article_saved_offline
			TranslationKey.ARTICLE_UPLOAD_AGAIN -> R.string.article_upload_again
			TranslationKey.ARTICLE_STATUS_READ -> R.string.article_status_read
			TranslationKey.ARTICLE_STATUS_UNREAD -> R.string.article_status_unread
			TranslationKey.ARTICLE_SOURCE_OPEN_IN_BROWSER -> R.string.article_source_open_in_browser
			TranslationKey.ARTICLE_VIA_SENDER_DETAILS -> R.string.article_via_sender_details
			TranslationKey.ARTICLE_VIA_OPEN_EMAIL -> R.string.article_via_open_email
			TranslationKey.ARTICLE_ESTIMATE_SECONDS_LEFT -> R.string.article_estimate_seconds_left
			TranslationKey.RELATIVE_TIME_PAST_YEARS -> R.string.relative_time_past_years
			TranslationKey.RELATIVE_TIME_PAST_MONTHS -> R.string.relative_time_past_months
			TranslationKey.RELATIVE_TIME_PAST_WEEKS -> R.string.relative_time_past_weeks
			TranslationKey.RELATIVE_TIME_PAST_DAYS -> R.string.relative_time_past_days
			TranslationKey.RELATIVE_TIME_PAST_HOURS -> R.string.relative_time_past_hours
			TranslationKey.RELATIVE_TIME_PAST_MINUTES -> R.string.relative_time_past_minutes
			TranslationKey.RELATIVE_TIME_PAST_SECONDS -> R.string.relative_time_past_seconds
			TranslationKey.RELATIVE_TIME_FUTURE_YEARS -> R.string.relative_time_future_years
			TranslationKey.RELATIVE_TIME_FUTURE_MONTHS -> R.string.relative_time_future_months
			TranslationKey.RELATIVE_TIME_FUTURE_WEEKS -> R.string.relative_time_future_weeks
			TranslationKey.RELATIVE_TIME_FUTURE_DAYS -> R.string.relative_time_future_days
			TranslationKey.RELATIVE_TIME_FUTURE_HOURS -> R.string.relative_time_future_hours
			TranslationKey.RELATIVE_TIME_FUTURE_MINUTES -> R.string.relative_time_future_minutes
			TranslationKey.RELATIVE_TIME_FUTURE_SECONDS -> R.string.relative_time_future_seconds
			TranslationKey.ERROR_API_NO_TOKEN -> R.string.error_api_no_token
			TranslationKey.ERROR_API_UNAUTHORIZED -> R.string.error_api_unauthorized
			TranslationKey.ERROR_API_SERVER -> R.string.error_api_server
			TranslationKey.ERROR_API_SERVER_WITH_CODE -> R.string.error_api_server_with_code
			TranslationKey.ERROR_API_REFUSED_FALLBACK -> R.string.error_api_refused_fallback
			TranslationKey.ERROR_API_UNSUPPORTED_MEDIA_TYPE -> R.string.error_api_unsupported_media_type
			TranslationKey.ERROR_API_DECODING -> R.string.error_api_decoding
			TranslationKey.ERROR_OAUTH_TOKEN_EXCHANGE_FAILED -> R.string.error_oauth_token_exchange_failed
			TranslationKey.ERROR_OAUTH_REFRESH_FAILED -> R.string.error_oauth_refresh_failed
			TranslationKey.ERROR_OAUTH_MALFORMED_RESPONSE -> R.string.error_oauth_malformed_response
			TranslationKey.ERROR_OAUTH_NO_REFRESH_TOKEN -> R.string.error_oauth_no_refresh_token
			TranslationKey.ERROR_OAUTH_SESSION_CHANGED -> R.string.error_oauth_session_changed
			TranslationKey.ERROR_AUTH_DENIED -> R.string.error_auth_denied
			TranslationKey.ERROR_AUTH_MISSING_CODE -> R.string.error_auth_missing_code
			TranslationKey.ERROR_AUTH_STATE_MISMATCH -> R.string.error_auth_state_mismatch
			TranslationKey.SHARE_STATUS_SAVED -> R.string.share_status_saved
			TranslationKey.SHARE_STATUS_NOT_LOGGED_IN -> R.string.share_status_not_logged_in
			TranslationKey.SHARE_STATUS_STORAGE_UNAVAILABLE -> R.string.share_status_storage_unavailable
			TranslationKey.SHARE_STATUS_NO_LINK -> R.string.share_status_no_link
			TranslationKey.SHARE_STATUS_PDF_NEEDS_LINK -> R.string.share_status_pdf_needs_link
			TranslationKey.SHARE_STATUS_PDF_NEEDS_LINK_CAPTION -> R.string.share_status_pdf_needs_link_caption
			TranslationKey.SHARE_FILE_NOT_SIGNED_IN -> R.string.share_file_not_signed_in
			TranslationKey.SHARE_STATUS_NO_SAVE_ACTION -> R.string.share_status_no_save_action
			TranslationKey.SHARE_STATUS_REFUSED_FALLBACK -> R.string.share_status_refused_fallback
			TranslationKey.SHARE_STATUS_FAILED_FALLBACK -> R.string.share_status_failed_fallback
			TranslationKey.OFFLINE_BANNER -> R.string.offline_banner
			TranslationKey.HEAL_CAPTURE_WAS_EMPTY -> R.string.heal_capture_was_empty
			TranslationKey.HEAL_NO_SAVE_CONTENT_ACTION -> R.string.heal_no_save_content_action
			TranslationKey.HEAL_PAGE_NOT_SERVED -> R.string.heal_page_not_served
			TranslationKey.READLIST_ADD_LINKS_HELP -> R.string.readlist_add_links_help
			TranslationKey.READLIST_HOME_STATUS -> R.string.readlist_home_status
			TranslationKey.OFFLINE_DOWNLOAD_FINDING -> R.string.offline_download_finding
			TranslationKey.OFFLINE_DOWNLOAD_PROGRESS -> R.string.offline_download_progress
			TranslationKey.OFFLINE_DOWNLOAD_CANCEL -> R.string.offline_download_cancel
			TranslationKey.OFFLINE_DOWNLOAD_DISMISS -> R.string.offline_download_dismiss
			TranslationKey.OFFLINE_DOWNLOAD_RESUMABLE -> R.string.offline_download_resumable
			TranslationKey.OFFLINE_DOWNLOAD_FAILED_COUNT -> R.string.offline_download_failed_count
			TranslationKey.OFFLINE_DOWNLOAD_NOT_READY_ONE -> R.string.offline_download_not_ready_one
			TranslationKey.OFFLINE_DOWNLOAD_NOT_READY_OTHER -> R.string.offline_download_not_ready_other
			TranslationKey.SIZE_KILOBYTES -> R.string.size_kilobytes
			TranslationKey.SIZE_MEGABYTES -> R.string.size_megabytes
			TranslationKey.SIZE_GIGABYTES -> R.string.size_gigabytes
			TranslationKey.MEDIA_UPLOAD_CHANNEL_NAME -> R.string.media_upload_channel_name
			TranslationKey.MEDIA_UPLOAD_CHANNEL_DESCRIPTION -> R.string.media_upload_channel_description
			TranslationKey.MEDIA_UPLOAD_NOTICE_UPLOADING_TITLE -> R.string.media_upload_notice_uploading_title
			TranslationKey.MEDIA_UPLOAD_NOTICE_SAVED_TITLE -> R.string.media_upload_notice_saved_title
			TranslationKey.MEDIA_UPLOAD_NOTICE_FAILED_TITLE -> R.string.media_upload_notice_failed_title
			TranslationKey.MEDIA_UPLOAD_STATUS_PREPARING -> R.string.media_upload_status_preparing
			TranslationKey.MEDIA_UPLOAD_STATUS_PERCENT -> R.string.media_upload_status_percent
			TranslationKey.MEDIA_UPLOAD_STATUS_SAVING -> R.string.media_upload_status_saving
			TranslationKey.MEDIA_UPLOAD_STATUS_WAITING -> R.string.media_upload_status_waiting
			TranslationKey.MEDIA_UPLOAD_STATUS_UPLOADING -> R.string.media_upload_status_uploading
			TranslationKey.MEDIA_UPLOAD_STATUS_SAVED -> R.string.media_upload_status_saved
			TranslationKey.TRY_AGAIN -> R.string.try_again
			TranslationKey.LIST_UPDATING -> R.string.list_updating
			TranslationKey.LIST_FILTERS -> R.string.list_filters
			TranslationKey.LIST_FILTERS_COUNT -> R.string.list_filters_count
			TranslationKey.MEDIA_UPLOAD_PROGRESS_SIZES -> R.string.media_upload_progress_sizes
			TranslationKey.MEDIA_UPLOAD_FAILURE_REFUSED_FALLBACK -> R.string.media_upload_failure_refused_fallback
			TranslationKey.MEDIA_UPLOAD_FAILURE_SHARE_AGAIN -> R.string.media_upload_failure_share_again
			TranslationKey.MEDIA_UPLOAD_FAILURE_SIGN_IN_AGAIN -> R.string.media_upload_failure_sign_in_again
			TranslationKey.MEDIA_UPLOAD_FAILURE_MAY_ALREADY_BE_SAVED -> R.string.media_upload_failure_may_already_be_saved
			TranslationKey.MEDIA_UPLOAD_FAILURE_UNSUPPORTED_TYPE -> R.string.media_upload_failure_unsupported_type
			TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LARGE -> R.string.media_upload_failure_too_large
			TranslationKey.MEDIA_UPLOAD_FAILURE_EMPTY -> R.string.media_upload_failure_empty
			TranslationKey.MEDIA_UPLOAD_FAILURE_TOO_LONG -> R.string.media_upload_failure_too_long
			TranslationKey.MEDIA_UPLOAD_FAILURE_NO_UPLOAD_LINK -> R.string.media_upload_failure_no_upload_link
			TranslationKey.MEDIA_UPLOAD_FAILURE_FILE_UNREADABLE -> R.string.media_upload_failure_file_unreadable
			TranslationKey.LISTEN_PREPARING -> R.string.listen_preparing
			TranslationKey.LISTEN_SPEAKING -> R.string.listen_speaking
			TranslationKey.LISTEN_PAUSED -> R.string.listen_paused
			TranslationKey.LISTEN_FINISHED -> R.string.listen_finished
			TranslationKey.LISTEN_NO_VOICE -> R.string.listen_no_voice
			TranslationKey.LISTEN_STOPPED -> R.string.listen_stopped
		}
}
