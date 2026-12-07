package cn.mcsrc.director;

import net.minecraft.network.RegistryFriendlyByteBuf;
import net.minecraft.network.codec.StreamCodec;
import net.minecraft.network.protocol.common.custom.CustomPacketPayload;
import net.minecraft.resources.Identifier;

public record DirectorActionPayload(String action, String targetUuid) implements CustomPacketPayload {
    public static final Type<DirectorActionPayload> TYPE = new Type<>(Identifier.fromNamespaceAndPath("srcdirector", "action"));
    public static final StreamCodec<RegistryFriendlyByteBuf, DirectorActionPayload> CODEC = StreamCodec.of(
            (buffer, value) -> { buffer.writeUtf(value.action(), 16); buffer.writeUtf(value.targetUuid(), 36); },
            buffer -> new DirectorActionPayload(buffer.readUtf(16), buffer.readUtf(36)));

    @Override public Type<? extends CustomPacketPayload> type() { return TYPE; }
}
