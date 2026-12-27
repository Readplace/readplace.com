import Foundation

enum CatalogLookup {
	static let english = localization("en", of: .main)

	static func localization(_ name: String, of bundle: Bundle) -> Bundle? {
		bundle.path(forResource: name, ofType: "lproj").flatMap(Bundle.init(path:))
	}

	static func string(forKey key: String, in bundle: Bundle) -> String {
		bundle.localizedString(forKey: key, value: english?.localizedString(forKey: key, value: nil, table: nil), table: nil)
	}
}

enum CatalogText: String, CaseIterable {
	case addLinksBack = "addLinks.back"
	case addLinksBody = "addLinks.body"
	case addLinksTitle = "addLinks.title"
	case addLinksToolbarLabel = "addLinks.toolbarLabel"
	case ageGateParentalApprovalMissing = "ageGate.parentalApprovalMissing"
	case ageGateUnder13 = "ageGate.under13"
	case articleRowEstimateAlmostThere = "articleRow.estimate.almostThere"
	case articleRowSavedOffline = "articleRow.savedOffline"
	case articleRowStatusRead = "articleRow.status.read"
	case articleRowStatusUnread = "articleRow.status.unread"
	case errorsApiDecoding = "errors.api.decoding"
	case errorsApiNoToken = "errors.api.noToken"
	case errorsApiRefusedFallback = "errors.api.refusedFallback"
	case errorsApiUnauthorized = "errors.api.unauthorized"
	case errorsApiUnsupportedMediaType = "errors.api.unsupportedMediaType"
	case errorsAuthMissingCode = "errors.auth.missingCode"
	case errorsAuthPresentationFailed = "errors.auth.presentationFailed"
	case errorsAuthStateMismatch = "errors.auth.stateMismatch"
	case errorsOauthMalformedResponse = "errors.oauth.malformedResponse"
	case errorsOauthNoRefreshToken = "errors.oauth.noRefreshToken"
	case errorsOauthRefreshFailed = "errors.oauth.refreshFailed"
	case errorsOauthSessionChanged = "errors.oauth.sessionChanged"
	case healCaptureWasEmpty = "heal.captureWasEmpty"
	case healNoSaveContentAction = "heal.noSaveContentAction"
	case healPageNotServed = "heal.pageNotServed"
	case listenAgain = "listen.again"
	case listenBack = "listen.back"
	case listenClose = "listen.close"
	case listenDismiss = "listen.dismiss"
	case listenFinished = "listen.finished"
	case listenForward = "listen.forward"
	case listenPause = "listen.pause"
	case listenPaused = "listen.paused"
	case listenPlay = "listen.play"
	case listenPreparing = "listen.preparing"
	case listenSpeaking = "listen.speaking"
	case listenStopped = "listen.stopped"
	case listenTryAgain = "listen.tryAgain"
	case loginFallbackSlogan = "login.fallbackSlogan"
	case loginLogIn = "login.logIn"
	case loginMusicMute = "login.music.mute"
	case loginMusicUnmute = "login.music.unmute"
	case loginPrivacyPolicy = "login.privacyPolicy"
	case loginReplayIntro = "login.replayIntro"
	case loginSignUp = "login.signUp"
	case mediaUploadCancel = "mediaUpload.cancel"
	case mediaUploadCardCanClose = "mediaUpload.card.canClose"
	case mediaUploadCardOpenToFinish = "mediaUpload.card.openToFinish"
	case mediaUploadCardUploaded = "mediaUpload.card.uploaded"
	case mediaUploadDismiss = "mediaUpload.dismiss"
	case mediaUploadFailureEmpty = "mediaUpload.failure.empty"
	case mediaUploadFailureFileUnreadable = "mediaUpload.failure.fileUnreadable"
	case mediaUploadFailureMayAlreadyBeSaved = "mediaUpload.failure.mayAlreadyBeSaved"
	case mediaUploadFailureNoSpace = "mediaUpload.failure.noSpace"
	case mediaUploadFailureNoUploadLink = "mediaUpload.failure.noUploadLink"
	case mediaUploadFailureRefused = "mediaUpload.failure.refused"
	case mediaUploadFailureShareAgain = "mediaUpload.failure.shareAgain"
	case mediaUploadFailureSignInAgain = "mediaUpload.failure.signInAgain"
	case mediaUploadFailureTooLong = "mediaUpload.failure.tooLong"
	case mediaUploadFailureUnsupportedType = "mediaUpload.failure.unsupportedType"
	case mediaUploadNotSignedIn = "mediaUpload.notSignedIn"
	case mediaUploadSaved = "mediaUpload.saved"
	case mediaUploadTryAgain = "mediaUpload.tryAgain"
	case mediaUploadWaiting = "mediaUpload.waiting"
	case offlineBanner = "offline.banner"
	case offlineEmptyList = "offline.emptyList"
	case offlineListProcessing = "offline.list.processing"
	case offlineListUnavailable = "offline.list.unavailable"
	case offlineReaderProcessing = "offline.reader.processing"
	case offlineReaderUnavailable = "offline.reader.unavailable"
	case offlineDownloadCancel = "offlineDownload.cancel"
	case offlineDownloadContinue = "offlineDownload.continue"
	case offlineDownloadDismiss = "offlineDownload.dismiss"
	case offlineDownloadFinding = "offlineDownload.finding"
	case readerOpenFailedBody = "reader.openFailed.body"
	case readerOpenFailedClose = "reader.openFailed.close"
	case readerOpenFailedTitle = "reader.openFailed.title"
	case readerOpening = "reader.opening"
	case readingListDestructiveConfirmCancel = "readingList.destructiveConfirm.cancel"
	case readingListDestructiveConfirmFallbackTitle = "readingList.destructiveConfirm.fallbackTitle"
	case readingListDestructiveConfirmMessage = "readingList.destructiveConfirm.message"
	case readingListDownloadUnread = "readingList.downloadUnread"
	case readingListDropExplanationOk = "readingList.dropExplanation.ok"
	case readingListEmptyBody = "readingList.empty.body"
	case readingListEmptyTitle = "readingList.empty.title"
	case readingListFilter = "readingList.filter"
	case readingListReadlistPicker = "readingList.readlistPicker"
	case readingListReadlistsMenu = "readingList.readlistsMenu"
	case readingListSignOut = "readingList.signOut"
	case shareDropCardCaption = "shareDrop.card.caption"
	case shareDropCardDone = "shareDrop.card.done"
	case shareDropCardTitle = "shareDrop.card.title"
	case shareDropRowChosen = "shareDrop.row.chosen"
	case shareDropRowOffer = "shareDrop.row.offer"
	case shareSheetNoLink = "shareSheet.noLink"
	case shareSheetNoSaveAction = "shareSheet.noSaveAction"
	case shareSheetNotSignedIn = "shareSheet.notSignedIn"
	case shareSheetOpenFailed = "shareSheet.openFailed"
	case shareSheetPdfWithoutLinkDetail = "shareSheet.pdfWithoutLink.detail"
	case shareSheetPdfWithoutLinkTitle = "shareSheet.pdfWithoutLink.title"
	case shareSheetPreparing = "shareSheet.preparing"
	case shareSheetRefusedFallback = "shareSheet.refusedFallback"
	case shareSheetSaveFailed = "shareSheet.saveFailed"
	case shareSheetSaved = "shareSheet.saved"
	case shareSheetSaving = "shareSheet.saving"
	case shareSheetStillSaving = "shareSheet.stillSaving"
	case webDialogCancel = "webDialog.cancel"
	case webDialogOk = "webDialog.ok"

	var text: String {
		CatalogLookup.string(forKey: rawValue, in: .main)
	}
}

enum CatalogFormat: String, CaseIterable {
	case articleRowEstimateRemaining = "articleRow.estimate.remaining"
	case errorsApiServerPlain = "errors.api.server.plain"
	case errorsApiServerWithCode = "errors.api.server.withCode"
	case errorsAuthDenied = "errors.auth.denied"
	case errorsOauthTokenExchangeFailed = "errors.oauth.tokenExchangeFailed"
	case listenNoVoice = "listen.noVoice"
	case mediaUploadFailedTitle = "mediaUpload.failed.title"
	case mediaUploadFailureTooLarge = "mediaUpload.failure.tooLarge"
	case mediaUploadUploadingPercent = "mediaUpload.uploading.percent"
	case mediaUploadUploadingSizes = "mediaUpload.uploading.sizes"
	case mediaUploadUploadingTitle = "mediaUpload.uploading.title"
	case offlineDownloadPartialFailure = "offlineDownload.partialFailure"
	case offlineDownloadProgress = "offlineDownload.progress"
	case offlineDownloadResumable = "offlineDownload.resumable"
	case readingListHomeReadlistSet = "readingList.homeReadlistSet"
	case shareDropExplanation = "shareDrop.explanation"
	case shareSheetStorageUnavailable = "shareSheet.storageUnavailable"

	private var format: String {
		CatalogLookup.string(forKey: rawValue, in: .main)
	}

	static func articleRowEstimateRemaining(seconds: Int) -> String {
		String(format: articleRowEstimateRemaining.format, String(seconds))
	}

	static func errorsApiServerPlain(status: Int) -> String {
		String(format: errorsApiServerPlain.format, String(status))
	}

	static func errorsApiServerWithCode(status: Int, code: String) -> String {
		String(format: errorsApiServerWithCode.format, String(status), code)
	}

	static func errorsAuthDenied(reason: String) -> String {
		String(format: errorsAuthDenied.format, reason)
	}

	static func errorsOauthTokenExchangeFailed(status: Int) -> String {
		String(format: errorsOauthTokenExchangeFailed.format, String(status))
	}

	static func listenNoVoice(language: String) -> String {
		String(format: listenNoVoice.format, language)
	}

	static func mediaUploadFailedTitle(fileName: String) -> String {
		String(format: mediaUploadFailedTitle.format, fileName)
	}

	static func mediaUploadFailureTooLarge(limit: String) -> String {
		String(format: mediaUploadFailureTooLarge.format, limit)
	}

	static func mediaUploadUploadingPercent(percentage: Int) -> String {
		String(format: mediaUploadUploadingPercent.format, String(percentage))
	}

	static func mediaUploadUploadingSizes(sent: String, total: String) -> String {
		String(format: mediaUploadUploadingSizes.format, sent, total)
	}

	static func mediaUploadUploadingTitle(fileName: String) -> String {
		String(format: mediaUploadUploadingTitle.format, fileName)
	}

	static func offlineDownloadPartialFailure(failed: Int, total: Int) -> String {
		String(format: offlineDownloadPartialFailure.format, String(failed), String(total))
	}

	static func offlineDownloadProgress(completed: Int, total: Int) -> String {
		String(format: offlineDownloadProgress.format, String(completed), String(total))
	}

	static func offlineDownloadResumable(completed: Int, total: Int) -> String {
		String(format: offlineDownloadResumable.format, String(completed), String(total))
	}

	static func readingListHomeReadlistSet(label: String) -> String {
		String(format: readingListHomeReadlistSet.format, label)
	}

	static func shareDropExplanation(label: String) -> String {
		String(format: shareDropExplanation.format, label)
	}

	static func shareSheetStorageUnavailable(status: OSStatus) -> String {
		String(format: shareSheetStorageUnavailable.format, String(status))
	}
}
