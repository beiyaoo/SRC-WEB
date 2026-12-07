package cn.mcsrc.director;

import cn.mcsrc.director.server.DirectorServer;
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.networking.v1.PayloadTypeRegistry;

public final class DirectorMod implements ModInitializer {
    public static final String ID = "srcdirector";
    public static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    @Override public void onInitialize() {
        PayloadTypeRegistry.playS2C().register(SnapshotPayload.TYPE, SnapshotPayload.CODEC);
        PayloadTypeRegistry.playC2S().register(DirectorActionPayload.TYPE, DirectorActionPayload.CODEC);
        DirectorServer.initialize();
    }
}
