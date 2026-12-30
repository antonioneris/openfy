package com.openfy.player.online

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.openfy.player.MainActivity
import com.openfy.player.R

/**
 * Keeps the process alive, with a progress notification, while the queue runs.
 * It is only started from the visible app and is never restarted by the system.
 */
class DownloadService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var graph: OnlineGraph
    private lateinit var wakeLock: PowerManager.WakeLock
    private var latestStartId = 0
    private var shownAt = 0L

    /** The running jobs, oldest first: the notification follows one, not each in turn. */
    private val runningJobs = LinkedHashMap<String, Job>()

    private val onJob: (Job) -> Unit = { job -> main.post { show(job) } }

    private val retry = Runnable {
        wakeLock.acquire(WAKE_TIMEOUT_MS)
        graph.engine.start()
    }

    private val onIdle: () -> Unit = {
        main.post {
            // Out of time: the service is stopping and only a new start may resume the queue.
            if (graph.engine.paused) return@post
            main.removeCallbacks(retry)
            // Something may have been added after the worker looked.
            val delay = graph.engine.queue.readyIn()
            when {
                delay == null -> stopSelfResult(latestStartId)
                delay <= 0 -> graph.engine.start()
                else -> waitFor(delay)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        graph = OnlineGraph.get(this)
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        // A foreground service alone does not keep the CPU awake with the screen off.
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OpenFy:downloads")
        wakeLock.setReferenceCounted(false)
        createChannel()
        graph.jobListeners.add(onJob)
        graph.engine.idleListeners.add(onIdle)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        latestStartId = startId
        // Every start must be answered with startForeground, whatever it asks.
        try {
            val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            } else {
                0
            }
            ServiceCompat.startForeground(this, PROGRESS_ID, progress(null), type)
        } catch (error: Exception) {
            // Refused (background start or exhausted time limit): the jobs wait for the app,
            // unless the player keeps the process alive.
            stopSelf()
            if (graph.playerAlive) graph.engine.start()
            return START_NOT_STICKY
        }
        running = true
        main.removeCallbacks(retry)
        wakeLock.acquire(WAKE_TIMEOUT_MS)
        if (intent?.action == ACTION_CANCEL) graph.engine.cancelFromNotification()
        graph.engine.start()
        return START_NOT_STICKY
    }

    /** Android 15 limits dataSync services to six hours a day in the background. */
    override fun onTimeout(startId: Int, fgsType: Int) {
        graph.engine.pause()
        main.removeCallbacks(retry)
        val paused = builder()
            .setContentTitle("Downloads pausados")
            .setContentText("Abra o OpenFy para continuar.")
            .setAutoCancel(true)
            .build()
        notifications().notify(PAUSED_ID, paused)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        running = false
        graph.jobListeners.remove(onJob)
        graph.engine.idleListeners.remove(onIdle)
        main.removeCallbacksAndMessages(null)
        if (wakeLock.isHeld) wakeLock.release()
        super.onDestroy()
    }

    /**
     * Waits for the next retry. A short wait keeps the CPU awake; a long one lets it
     * sleep, so the timer may fire late, and opening the app also resumes.
     */
    private fun waitFor(delay: Long) {
        runningJobs.clear()
        if (delay <= AWAKE_WAIT_MS) {
            wakeLock.acquire(delay + WAKE_SLACK_MS)
        } else if (wakeLock.isHeld) {
            wakeLock.release()
        }
        val waiting = graph.engine.queue.queuedCount()
        val notice = builder()
            .setContentTitle("Downloads em espera")
            .setContentText("Nova tentativa em instantes ($waiting na fila).")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, "Cancelar tudo", cancelIntent())
            .build()
        notifications().notify(PROGRESS_ID, notice)
        main.postDelayed(retry, delay)
    }

    private fun show(job: Job) {
        if (job.state == JobState.RUNNING) runningJobs[job.videoId] = job else runningJobs.remove(job.videoId)
        val now = System.currentTimeMillis()
        if (now - shownAt < 500) return
        val shown = runningJobs.values.firstOrNull() ?: return
        shownAt = now
        wakeLock.acquire(WAKE_TIMEOUT_MS)
        notifications().notify(PROGRESS_ID, progress(shown))
    }

    private fun cancelIntent(): PendingIntent = PendingIntent.getService(
        this, 1, Intent(this, DownloadService::class.java).setAction(ACTION_CANCEL),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    /** An album or playlist counts its songs; loose songs show the current one's bytes. */
    private fun progress(job: Job?): Notification {
        val batch = job?.let { graph.engine.queue.batchOf(it.videoId) }
        val total = job?.totalBytes ?: 0L
        val percent = if (job != null && total > 0) (job.bytes * 100 / total).toInt() else 0
        val waiting = graph.engine.queue.queuedCount()
        val song = job?.let { listOf(it.request.title, it.request.artist).filter(String::isNotEmpty).joinToString(" - ") }
        return builder()
            .setContentTitle(batch?.name?.takeIf { it.isNotEmpty() } ?: "Baixando música")
            .setContentText(song)
            .setSubText(
                when {
                    batch != null -> "${batch.finished} de ${batch.total}"
                    waiting > 0 -> "mais $waiting na fila"
                    else -> null
                }
            )
            .apply {
                if (batch != null) setProgress(batch.total, batch.finished, false)
                else setProgress(100, percent, total <= 0)
            }
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .addAction(0, "Cancelar tudo", cancelIntent())
            .build()
    }

    private fun builder(): NotificationCompat.Builder {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentIntent(open)
    }

    private fun notifications() = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW)
            notifications().createNotificationChannel(channel)
        }
    }

    companion object {
        private const val CHANNEL = "downloads"
        private const val PROGRESS_ID = 1
        private const val PAUSED_ID = 2
        private const val ACTION_CANCEL = "com.openfy.player.CANCEL_DOWNLOADS"
        private const val WAKE_TIMEOUT_MS = 10L * 60 * 1000
        private const val AWAKE_WAIT_MS = 4L * 60 * 1000
        private const val WAKE_SLACK_MS = 10_000L

        /** In the foreground, so it answers for the queue. */
        @Volatile
        var running = false
            private set

        /**
         * Only valid while the app is visible; otherwise the player runs the jobs, if there
         * is one, or they stay queued for later.
         */
        fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, DownloadService::class.java))
            } catch (error: IllegalStateException) {
                // ForegroundServiceStartNotAllowedException: the next resume tries again.
                val graph = OnlineGraph.get(context)
                if (graph.playerAlive) graph.engine.start()
            }
        }
    }
}
