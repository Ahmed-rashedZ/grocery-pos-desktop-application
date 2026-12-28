package ly.nivo.stock;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle state) {
        registerPlugin(StockPlugin.class);
        super.onCreate(state);
    }
}
