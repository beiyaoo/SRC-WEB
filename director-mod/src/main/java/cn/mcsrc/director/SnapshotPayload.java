package cn.mcsrc.director;

import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.Identifier;

public record SnapshotPayload(String json) implements CustomPacketPayload {
    public static final int MAX_LENGTH = 262_144;
    public static final Type<SnapshotPayload> TYPE = new Type<>(Identifier.fromNamespaceAndPath("srcdirector", "snapshot"));
    public static final StreamCodec<RegistryFriendlyByteBuf, SnapshotPayload> CODEC = StreamCodec.of(
            (buffer, value) -> buffer.writeUtf(value.json(), MAX_LENGTH),
            buffer -> new SnapshotPayload(buffer.readUtf(MAX_LENGTH)));

    @Override public Type<? extends CustomPacketPayload> type() { return TYPE; }
}
