package com.openfy.player;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;
import com.openfy.player.online.OpenFyOnlinePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Plugins must be registered before super.onCreate, which creates the bridge.
        registerPlugin(OpenFyOnlinePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
