package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlaybackAccountingTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun absoluteAndEndTimersFadeOnlyInTheFinalFiveSeconds() {
        val timer = SleepTimer().apply { volume = 0.8f }
        timer.target = 20_000L
        assertEquals(0.8f, timer.gain(timer.remaining(10_000, 0, 0)), 0f)
        assertEquals(0.4f, timer.gain(timer.remaining(17_500, 0, 0)), 0f)
        assertEquals(0f, timer.gain(timer.remaining(20_001, 0, 0)), 0f)
        timer.target = "end"
        assertEquals(0.8f, timer.gain(timer.remaining(0, 0, 500)), 0f)
        assertEquals(0.4f, timer.gain(timer.remaining(0, 30_000, 27_500)), 0f)
        timer.target = null
        assertEquals(0.8f, timer.gain(timer.remaining(0, 30_000, 30_000)), 0f)
    }

    @Test
    fun pauseSeekAndRepeatCountOnlyElapsedPlayback() {
        val file = ListeningFile(temp.newFile())
        val listening = Listening(file::record)
        listening.update(0, 100, true, "a")
        listening.update(4000, 4100, false, "a")
        listening.update(60_000, 60_100, true, "a")
        listening.update(66_000, 66_100, true, "a")
        listening.update(68_000, 68_100, true, "a", restart = true)
        listening.update(78_000, 78_100, true, "b")
        val entries = file.list()
        assertEquals(4, entries.length())
        assertEquals(listOf(0, 1, 0, 1), List(4) { entries.getJSONObject(it).getInt("plays") })
        assertEquals(listOf(4, 6, 2, 10), List(4) { entries.getJSONObject(it).getInt("seconds") })
    }

    @Test
    fun processDeathRecoversOnlyCommittedEntriesAndKeepsAcknowledgements() {
        val file = temp.newFile()
        val listening = Listening(ListeningFile(file)::record)
        listening.update(0, 0, true, "a")
        listening.update(10_000, 10_000, true, "a")
        listening.update(40_000, 40_000, true, "a")
        file.appendText("{\"entries\":[")
        val recovered = ListeningFile(file)
        val first = recovered.list().getJSONObject(0).getString("entryId")
        val second = recovered.list().getJSONObject(1).getString("entryId")
        assertNotEquals(first, second)
        recovered.acknowledge(listOf(first, first))
        val restored = ListeningFile(file)
        restored.acknowledge(listOf(first))
        assertEquals(1, restored.list().length())
        assertEquals(second, restored.list().getJSONObject(0).getString("entryId"))
        assertEquals(0, restored.list().getJSONObject(0).getInt("plays"))
    }
}
