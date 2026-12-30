package com.openfy.player.online

import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaButtonReceiver
import java.io.File

/** Play pressed on a headset or in the car with the app closed. */
@OptIn(UnstableApi::class)
class ResumeReceiver : MediaButtonReceiver() {
    /** With nothing to play, the service could not show the notification the system demands. */
    override fun shouldStartForegroundService(context: Context, intent: Intent): Boolean =
        File(context.noBackupFilesDir, SavedQueue.FILE).isFile
}
